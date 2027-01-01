/**
 * @file document-disk-sync.ts
 * @module apps/desktop/app/controller/document-disk-sync
 * @description
 * 当前文档与磁盘的**期望基线**，以及「跟随外部磁盘变更」的三向裁决落地。
 *
 * 分工（谁拥有什么）：
 * - 编辑语义（刷新 / 安全合并 / 冲突的判定与合并算法）在 `@md-editor/core`；
 * - 磁盘读写与内容版本令牌在原生层（`document_sync.rs`）；
 * - 这里只持有「上一次观测到的磁盘状态」并把它和文档状态机、原生监听接起来。
 *
 * 基线只由两类事件推进：**打开**（原生读到的文本 + 版本）与**成功保存**（提交时返回的版本）。
 * 落盘保护（`expectedVersionFor`）与外部变更判定都读同一份基线，因此：
 * - 缓冲区干净时的显式保存同样受保护（不依赖监听事件是否到达）；
 * - 迟到或缺失的监听事件不会让基线漂移（版本不一致才重新读取）；
 * - 自身保存产生的监听事件读回同一版本，天然是 no-op。
 */

import {
  decideExternalDiskChange,
  type DiskDocumentState,
  type DocumentSnapshot,
  type DocumentState,
  type ExternalConflictReason,
} from "@md-editor/core";
import { normalizeLineEndings } from "@md-editor/shared";
import type { DocumentDiskSnapshot } from "../../types";

/** 上一次「打开」或「成功保存」观测到的磁盘状态 */
export interface DocumentDiskBaseline {
  readonly filePath: string;
  readonly markdown: string;
  readonly version: string;
}

/**
 * 打开审阅的原因。
 *
 * `disk-unknown` 是宿主独占的一种：原生守卫拒绝了写入，但三向裁决既没读到可比较的磁盘内容
 * （权限/IO 失败、保存进行中），也没读出一处变更（磁盘与基线一致）。这时连差异都展示不了，
 * 审阅只能如实说明「草稿还在、磁盘状态未知」，并保留「保留草稿 / 另存为」两条可操作路径。
 */
export type ExternalConflictReviewReason = ExternalConflictReason | "disk-unknown";

/** 需要人工审阅的外部变更（本地化差异审阅的输入） */
export interface ExternalConflictReview {
  readonly filePath: string;
  readonly reason: ExternalConflictReviewReason;
  /** 当前磁盘内容；`null` 表示文件已不在磁盘上 */
  readonly disk: DiskDocumentState | null;
  readonly draftMarkdown: string;
  /**
   * 打开这份审阅时的文档代际**身份绑定**。
   *
   * 审阅窗口比文档活得久：换文件、新建、整篇替换同一路径（重开）都会推进代际，
   * 而窗口仍可能留在界面上。三个动作只能作用于「发起审阅的那一篇」，代际不符即作废。
   */
  readonly documentGeneration: number;
}

/** 一次显式「载入磁盘版本」的目标：发起该动作的那份审阅所代表的文档。 */
export interface DiskVersionLoadTarget {
  readonly filePath: string;
  readonly documentGeneration: number;
}

/** 外部同步失败/让路的细分原因（便于测试断言「为什么没动」） */
export type DocumentDiskSyncSkipReason =
  | "untitled"
  | "no-baseline"
  | "save-in-flight"
  | "stale-read"
  /** 审阅代表的已经不是当前这篇文档（路径或代际不符），动作整轮作废 */
  | "stale-review"
  | "read-failed"
  | "document-busy"
  | "reconciling";

/** 一次外部变更裁决的结果 */
export type DocumentDiskSyncResult =
  | { readonly kind: "unchanged" }
  | { readonly kind: "skipped"; readonly reason: DocumentDiskSyncSkipReason }
  | { readonly kind: "refreshed"; readonly filePath: string }
  | { readonly kind: "merged"; readonly filePath: string }
  | {
      readonly kind: "conflict";
      readonly filePath: string;
      readonly reason: ExternalConflictReason;
    };

export interface DocumentDiskSyncPorts {
  /** 编辑器文档状态机（模块单例 `runtime.document`） */
  readonly document: DocumentState;
  /** 读取磁盘当前内容与版本；`null` 表示文件已不存在 */
  readDisk(filePath: string): Promise<DocumentDiskSnapshot | null>;
  /** 是否有保存正在进行（避免与结算竞态） */
  isSaveInFlight(): boolean;
  /** 打开本地化差异审阅（只展示，不写盘） */
  openConflictReview(review: ExternalConflictReview): void;
  /** 关闭审阅窗口（审阅随文档边界失效时由宿主调用） */
  closeConflictReview(): void;
  /**
   * 此刻**真正开着**的审阅窗口；`null` 表示窗口已关闭。
   *
   * 去重只认这份实际状态：窗口以任何方式关掉（三个动作中的任意一个、载入失败、另存为被取消），
   * 之后的同版本冲突都必须能重新弹出审阅。
   */
  currentConflictReview(): ExternalConflictReview | null;
}

let baseline: DocumentDiskBaseline | null = null;
let reconciling = false;
let rerunRequested = false;
let savesInFlight = 0;

/**
 * 有一份外部变更在让路时被丢弃、还没重新裁决。
 *
 * 保存进行中、文档忙碌、磁盘读取失败这三种让路都不改动任何状态，但也不能就此永久丢弃：
 * 否则编辑器会一直显示改动前的内容，直到下一次外部写入。结算后必须再判一次。
 */
let unappliedExternalChange = false;

/**
 * 标记一次保存开始/结束。
 *
 * 保存「进行中」时外部变更裁决必须让路：此时磁盘内容即将被本次提交改写，
 * 用读取到的旧内容刷新或合并会与结算结果互相覆盖。
 */
export function beginDocumentSave(): void {
  savesInFlight += 1;
}

/**
 * 结束一次保存，返回「保存期间有外部变更被丢弃，结算后必须重新裁决」。
 *
 * 保存期间到达的监听事件会因为 `save-in-flight` / `document-busy` / `read-failed` 让路，
 * 那一整个回合什么都没落地。调用方拿到 `true` 时要在基线推进之后补跑一轮裁决，否则
 * 编辑器会一直停在改动前的内容上，直到下一次外部写入。
 */
export function endDocumentSave(): boolean {
  savesInFlight = Math.max(0, savesInFlight - 1);
  if (savesInFlight > 0 || !unappliedExternalChange) {
    return false;
  }
  unappliedExternalChange = false;
  return true;
}

export function isDocumentSaveInFlight(): boolean {
  return savesInFlight > 0;
}

/**
 * 「稍后就有答案」的让路原因：不打开「磁盘状态未知」审阅。
 *
 * - `save-in-flight`：保存正在结算，磁盘即将被改写；`endDocumentSave()` 会报告被丢弃的
 *   那一轮，由保存流水线在基线推进后补判；
 * - `reconciling`：另一轮核对已经在读磁盘，它的结论就是这次要的答案。
 */
const DEFERRED_SKIP_REASONS: ReadonlySet<DocumentDiskSyncSkipReason> = new Set([
  "save-in-flight",
  "reconciling",
]);

/** 清空本模块的全部进程内状态（测试与「关闭文档」使用）。 */
export function resetDocumentDiskSyncState(): void {
  baseline = null;
  reconciling = false;
  rerunRequested = false;
  savesInFlight = 0;
  unappliedExternalChange = false;
}

/** 打开文档后登记基线。 */
export function adoptOpenedDocument(input: {
  readonly filePath: string;
  readonly markdown: string;
  readonly version?: string;
}): void {
  baseline =
    input.version === undefined
      ? null
      : {
          filePath: input.filePath,
          markdown: normalizeLineEndings(input.markdown),
          version: input.version,
        };
}

/**
 * 成功保存后推进基线（含「另存为」换路径）。
 *
 * 没有版本令牌（宿主无法观测内容版本）时基线退化为「不可保护」，
 * 而不是拿一个伪造的令牌继续比对。
 */
export function adoptCommittedSave(input: {
  readonly filePath: string;
  readonly markdown: string;
  readonly version?: string;
}): void {
  baseline =
    input.version === undefined
      ? null
      : {
          filePath: input.filePath,
          markdown: normalizeLineEndings(input.markdown),
          version: input.version,
        };
}

/** 文档被重命名/移动时让基线跟随同一份内容。 */
export function followDocumentPath(filePath: string | null): void {
  if (!baseline) return;
  if (filePath === null || filePath === baseline.filePath) {
    if (filePath === null) baseline = null;
    return;
  }
  baseline = { ...baseline, filePath };
}

/** 丢弃基线（新建文档、关闭文档或无法确定基线时）。 */
export function clearDocumentDiskBaseline(): void {
  baseline = null;
}

/** 当前基线（只读副本；测试与诊断用）。 */
export function documentDiskBaseline(): DocumentDiskBaseline | null {
  return baseline;
}

/**
 * 保存时交给原生层的期望版本。
 *
 * 只在基线确实指向同一路径时提供；否则返回 `undefined`（该次保存不做基线保护），
 * 而不是拿别的文件的版本去比对。
 */
export function expectedVersionFor(filePath: string): string | undefined {
  return baseline && baseline.filePath === filePath ? baseline.version : undefined;
}

/**
 * 外部变更裁决：读取磁盘 → 三向判定 → 落地（刷新/合并）或打开差异审阅。
 *
 * 迟到的监听事件、切换文档、保存进行中以及无法确认的读取都不会改动任何状态。
 */
export async function reconcileExternalDiskChange(
  ports: DocumentDiskSyncPorts,
): Promise<DocumentDiskSyncResult> {
  if (reconciling) {
    // 裁决进行中收到的新事件：标记重跑，让本次裁决结束后立刻按最新磁盘状态再判一次。
    rerunRequested = true;
    return { kind: "skipped", reason: "reconciling" };
  }
  reconciling = true;
  try {
    // 返回**第一轮**的结果：后续重跑是对结果的确认，不应该把「已合并/已刷新」
    // 改写成「无变化」而让调用方漏掉提示。
    const first = await reconcileOnce(ports);
    while (rerunRequested) {
      rerunRequested = false;
      await reconcileOnce(ports);
    }
    return first;
  } finally {
    reconciling = false;
    rerunRequested = false;
  }
}

/**
 * 用户选择「载入磁盘版本」：丢弃草稿并采用磁盘当前内容与版本。
 *
 * @param target 发起这份审阅的文档身份。载入只能落在**这一篇**上：界面上的旧弹窗可能在
 * 文档边界之后仍然可见，这条校验与「文档边界后关窗」彼此独立，任何一方缺席都不会误改文档。
 */
export async function loadDiskVersion(
  ports: DocumentDiskSyncPorts,
  target: DiskVersionLoadTarget,
  settleInput: () => boolean = () => true,
): Promise<DocumentDiskSyncResult> {
  const snapshot = ports.document.getSnapshot();
  if (
    snapshot.filePath !== target.filePath ||
    snapshot.documentGeneration !== target.documentGeneration
  ) {
    return { kind: "skipped", reason: "stale-review" };
  }
  if (ports.isSaveInFlight()) return { kind: "skipped", reason: "save-in-flight" };

  const disk = await readDiskSafely(ports, target.filePath);
  if (disk === undefined) return { kind: "skipped", reason: "read-failed" };
  if (disk === null) {
    return { kind: "conflict", filePath: target.filePath, reason: "disk-missing" };
  }
  // 读取期间又开始了保存：磁盘马上会被本次提交改写，此刻读到的文本不能落地。
  // 事件不丢：标记后由保存结算补判（与监听事件走同一条让路约定）。
  if (ports.isSaveInFlight()) {
    unappliedExternalChange = true;
    return { kind: "skipped", reason: "save-in-flight" };
  }

  // 读取期间切换了文档：这份磁盘内容属于上一篇，绝不能落到当前缓冲区里。
  const after = ports.document.getSnapshot();
  if (
    after.filePath !== target.filePath ||
    after.documentGeneration !== target.documentGeneration
  ) {
    return { kind: "skipped", reason: "stale-read" };
  }

  const diskMarkdown = normalizeLineEndings(disk.markdown);
  if (!settleInput()) return { kind: "skipped", reason: "document-busy" };
  // 乐观令牌必须是**用户确认那一刻**的快照：读取磁盘期间新打的字不在这次授权范围内。
  // 若改用 await 之后的版本号，状态机就会把「已经变过」的正文当成已核对的内容，
  // 于是用户点完按钮后又敲的字被静默丢弃。
  const applied = applyDocumentContent(ports.document, snapshot, diskMarkdown, diskMarkdown);
  if (applied !== "applied") return { kind: "skipped", reason: skipReasonFor(applied) };
  adoptCommittedSave({
    filePath: target.filePath,
    markdown: disk.markdown,
    version: disk.version,
  });
  return { kind: "refreshed", filePath: target.filePath };
}

/** 审阅是否仍代表当前这篇文档（同一路径 + 同一代际）。 */
export function conflictReviewTargetsDocument(
  review: ExternalConflictReview,
  snapshot: DocumentSnapshot,
): boolean {
  return (
    review.filePath === snapshot.filePath &&
    review.documentGeneration === snapshot.documentGeneration
  );
}

/**
 * 文档边界后立刻作废还开着的审阅。
 *
 * 窗口属于发起它的那篇文档：换文件、新建、整篇替换（含重开同一路径）之后，三个动作已经没有
 * 作用对象。宿主在文档身份变化时调用这里，用户就不会对着一个「点了会改别的文件」的窗口。
 */
export function closeInvalidatedConflictReview(ports: DocumentDiskSyncPorts): void {
  const review = ports.currentConflictReview();
  if (!review) return;
  if (conflictReviewTargetsDocument(review, ports.document.getSnapshot())) return;
  ports.closeConflictReview();
}

/**
 * 原生守卫拒绝写入后的兜底审阅。
 *
 * 三向裁决只有在**读到磁盘状态**时才可能打开审阅：读取失败、文档忙碌都只返回
 * `skipped`，而磁盘与基线一致时返回 `unchanged`。若就此收尾，用户按下的 Cmd+S 会变成零反馈
 * 的空操作（既不写盘、也不提示），「每次被拒绝的写入都收在一个可操作的界面里」的承诺就落空了。
 * 这里补一次「磁盘状态未知」的审阅：载入磁盘版本不可用，但保留草稿与另存为仍然可用。
 *
 * 例外是「答案已在路上」的两类让路（见 `DEFERRED_SKIP_REASONS`）：它们不该被说成未知状态。
 *
 * @param event 被拒绝的那次裁决结果
 * @param filePath 被拒绝的保存目标（不是当前快照路径：裁决期间可能已切换文档）
 * @returns 是否补开了审阅
 */
export function openRejectedSaveReview(
  ports: DocumentDiskSyncPorts,
  event: DocumentDiskSyncResult,
  filePath: string,
): boolean {
  if (event.kind !== "skipped" && event.kind !== "unchanged") {
    return false;
  }
  if (event.kind === "skipped" && DEFERRED_SKIP_REASONS.has(event.reason)) {
    // 这两种让路都有确定答案在路上，不是「磁盘状态未知」。
    return false;
  }
  const snapshot = ports.document.getSnapshot();
  if (snapshot.filePath !== filePath) {
    // 前台已经换成另一篇文档：此时弹这篇的审阅，窗口里三个动作都会作用在别的文档上，
    // 宁可不弹（用户已经离开这篇，也就没有「看着它却毫无反应」的问题）。
    return false;
  }
  openReviewOnce(ports, {
    filePath,
    reason: "disk-unknown",
    disk: null,
    draftMarkdown: snapshot.markdown,
    documentGeneration: snapshot.documentGeneration,
  });
  return true;
}

async function reconcileOnce(ports: DocumentDiskSyncPorts): Promise<DocumentDiskSyncResult> {
  const snapshot = ports.document.getSnapshot();
  const filePath = snapshot.filePath;
  if (!filePath) return { kind: "skipped", reason: "untitled" };
  const current = baseline;
  if (!current || current.filePath !== filePath) {
    return { kind: "skipped", reason: "no-baseline" };
  }
  if (ports.isSaveInFlight()) {
    // 磁盘马上会被本次提交改写，此刻读到的内容没有参考价值；但事件不能丢，
    // 记下来让保存结算后的那一轮裁决补上。
    unappliedExternalChange = true;
    return { kind: "skipped", reason: "save-in-flight" };
  }

  const observedVersion = current.version;
  const disk = await readDiskSafely(ports, filePath);
  if (disk === undefined) {
    // 权限/瞬时 IO 失败：这一轮什么都判不出来。标记留到保存结算后再判一次，
    // 同时由宿主播报一条轻提示（见 `use-document-watcher.ts` 的监听回调）——
    // 编辑器停在旧内容上而用户零提示，才是真正的「死路」。
    // 不做 JS 侧重试：原生读取已对瞬时 NotFound 做过重试，其余错误只回字符串，
    // 前端无法区分瞬时与永久，盲目重试只会把持续失败变成反复读盘。
    unappliedExternalChange = true;
    return { kind: "skipped", reason: "read-failed" };
  }

  // 读取是异步的：期间可能已经切文档、输入、开始了一次保存、或有一次保存推进了基线。
  // 这些都是「本次读取已过期」的信号，必须整轮放弃，绝不用过期快照覆盖新内容。
  if (ports.isSaveInFlight()) {
    // 保存开始于读取期间：磁盘马上会被本次提交改写，此刻读到的内容没有参考价值。
    // 不是「磁盘状态未知」（结算后就知道了），所以记下来交给结算补判，不弹审阅。
    unappliedExternalChange = true;
    return { kind: "skipped", reason: "save-in-flight" };
  }
  const after = ports.document.getSnapshot();
  if (
    after.filePath !== filePath ||
    after.documentGeneration !== snapshot.documentGeneration ||
    baseline === null ||
    baseline.filePath !== filePath ||
    baseline.version !== observedVersion
  ) {
    return { kind: "skipped", reason: "stale-read" };
  }

  const decision = decideExternalDiskChange({
    baseline: { markdown: current.markdown, version: current.version },
    disk,
    draftMarkdown: after.markdown,
  });

  if (decision.kind === "unchanged") {
    return { kind: "unchanged" };
  }

  if (decision.kind === "conflict") {
    openReviewOnce(ports, {
      filePath,
      reason: decision.reason,
      disk: decision.disk,
      draftMarkdown: after.markdown,
      documentGeneration: after.documentGeneration,
    });
    return { kind: "conflict", filePath, reason: decision.reason };
  }

  const diskMarkdown = normalizeLineEndings(decision.disk.markdown);
  if (decision.kind === "refresh") {
    // 缓冲区干净时「基线」也要在文档状态机里前进（savedMarkdown = 磁盘文本），
    // 否则刷新后仍会被算成 dirty。
    const applied = applyDocumentContent(ports.document, after, diskMarkdown, diskMarkdown);
    if (applied !== "applied") {
      // 文档状态机此刻不接（组合输入/预留操作）或文档已被改：内容没落地，
      // 事件要留着重判。
      unappliedExternalChange = true;
      return { kind: "skipped", reason: skipReasonFor(applied) };
    }
    adoptCommittedSave({ filePath, markdown: diskMarkdown, version: decision.disk.version });
    return { kind: "refreshed", filePath };
  }

  const mergedMarkdown = normalizeLineEndings(decision.markdown);
  const applied = applyDocumentContent(ports.document, after, mergedMarkdown, diskMarkdown);
  if (applied !== "applied") {
    unappliedExternalChange = true;
    return { kind: "skipped", reason: skipReasonFor(applied) };
  }
  // 基线推进到磁盘文本：剩下的 `merged !== disk` 部分仍是未保存草稿。
  adoptCommittedSave({ filePath, markdown: diskMarkdown, version: decision.disk.version });
  return { kind: "merged", filePath };
}

/** 内容落地失败（文档状态机不接 / 文档已变）对应的让路原因。 */
function skipReasonFor(outcome: "document-busy" | "stale"): DocumentDiskSyncSkipReason {
  return outcome === "stale" ? "stale-read" : "document-busy";
}

/**
 * 把外部内容落成「同一篇文档」的核对结果。
 *
 * 关键契约在 core 一侧（`reconcileExternalContent`）：**不递增 documentGeneration**，
 * 正文与磁盘基线在同一个快照里前进。于是渲染层能把差异落成一次局部事务，选区、视口
 * 与已有撤销栈全部保留 —— 整篇重装载（旧做法）会重建 CodeMirror 的 EditorState，
 * 用户按 Cmd+Z 再也回不到自己刚打的字。
 *
 * `savedMarkdown` 单独给出，才能在合并后继续把未保存草稿标记为 dirty；它与 `markdown`
 * 同属一次提交，因此「内容已核对」与「磁盘基线已对齐」不会出现中间态。
 *
 * @returns `"applied"` 已落地；`"stale"` 文档在读取磁盘后已变；`"document-busy"` 状态机此刻不接
 */
function applyDocumentContent(
  document: DocumentState,
  current: DocumentSnapshot,
  markdown: string,
  savedMarkdown: string,
): "applied" | "stale" | "document-busy" {
  const result = document.reconcileExternalContent(
    {
      markdown,
      savedMarkdown,
      expectedGeneration: current.documentGeneration,
      expectedContentRevision: current.contentRevision,
    },
    { kind: "command", commandId: "file.externalChange" },
  );
  if (result.status === "applied" || result.status === "noop") {
    return "applied";
  }
  return result.status === "stale" ? "stale" : "document-busy";
}

/**
 * 同一份外部版本的审阅键。
 *
 * 只由「文件 + 原因 + 磁盘内容版本」构成：同一版本反复到来的监听事件是同一件事，
 * 磁盘内容一变（新版本）就是新的一件事。
 */
function reviewKey(review: ExternalConflictReview): string {
  // 代际也是身份的一部分：同一路径重新打开是另一篇文档，旧审阅不得抑制它的新审阅。
  return `${review.filePath}\u0000${review.documentGeneration}\u0000${review.reason}\u0000${review.disk?.version ?? "missing"}`;
}

/**
 * 打开审阅，但同一个外部版本不重复弹窗。
 *
 * 去重依据是**审阅窗口此刻真的开着**（`currentConflictReview()`），而不是模块内部记住的
 * 上一次弹窗：窗口一旦关掉，去重条件就不成立。这样「载入磁盘版本」失败（读盘失败、文件已消失、
 * 保存抢先）或「另存为」被取消之后，下一次被拒绝的写入仍会重新弹出审阅 —— 否则一次失败的
 * 解决动作会让之后每次 Cmd+S 都变成零反馈的空操作；而窗口还开着时，重复的监听事件照旧被抑制。
 */
function openReviewOnce(ports: DocumentDiskSyncPorts, review: ExternalConflictReview): void {
  const open = ports.currentConflictReview();
  if (open !== null && reviewKey(open) === reviewKey(review)) return;
  ports.openConflictReview(review);
}

/** `undefined` = 读取失败；`null` = 文件确实不存在。 */
async function readDiskSafely(
  ports: DocumentDiskSyncPorts,
  filePath: string,
): Promise<DocumentDiskSnapshot | null | undefined> {
  try {
    return await ports.readDisk(filePath);
  } catch (error) {
    console.warn("[DocumentDiskSync] 读取磁盘文档失败", error);
    return undefined;
  }
}
