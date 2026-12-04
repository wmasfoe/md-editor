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

/** 需要人工审阅的外部变更（本地化差异审阅的输入） */
export interface ExternalConflictReview {
  readonly filePath: string;
  readonly reason: ExternalConflictReason;
  /** 当前磁盘内容；`null` 表示文件已不在磁盘上 */
  readonly disk: DiskDocumentState | null;
  readonly draftMarkdown: string;
}

/** 外部同步失败/让路的细分原因（便于测试断言「为什么没动」） */
export type DocumentDiskSyncSkipReason =
  | "untitled"
  | "no-baseline"
  | "save-in-flight"
  | "stale-read"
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
}

let baseline: DocumentDiskBaseline | null = null;
let reconciling = false;
let rerunRequested = false;
let reviewing: { readonly key: string } | null = null;
let savesInFlight = 0;

/**
 * 标记一次保存开始/结束。
 *
 * 保存「进行中」时外部变更裁决必须让路：此时磁盘内容即将被本次提交改写，
 * 用读取到的旧内容刷新或合并会与结算结果互相覆盖。
 */
export function beginDocumentSave(): void {
  savesInFlight += 1;
}

export function endDocumentSave(): void {
  savesInFlight = Math.max(0, savesInFlight - 1);
}

export function isDocumentSaveInFlight(): boolean {
  return savesInFlight > 0;
}

/** 清空本模块的全部进程内状态（测试与「关闭文档」使用）。 */
export function resetDocumentDiskSyncState(): void {
  baseline = null;
  reconciling = false;
  rerunRequested = false;
  reviewing = null;
  savesInFlight = 0;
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
  reviewing = null;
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
  reviewing = null;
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
  reviewing = null;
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

/** 用户选择「载入磁盘版本」：丢弃草稿并采用磁盘当前内容与版本。 */
export async function loadDiskVersion(
  ports: DocumentDiskSyncPorts,
): Promise<DocumentDiskSyncResult> {
  const snapshot = ports.document.getSnapshot();
  const filePath = snapshot.filePath;
  if (!filePath) return { kind: "skipped", reason: "untitled" };
  if (ports.isSaveInFlight()) return { kind: "skipped", reason: "save-in-flight" };

  const disk = await readDiskSafely(ports, filePath);
  if (disk === undefined) return { kind: "skipped", reason: "read-failed" };
  if (disk === null) return { kind: "conflict", filePath, reason: "disk-missing" };

  // 读取期间切换了文档：这份磁盘内容属于上一篇，绝不能落到当前缓冲区里。
  const after = ports.document.getSnapshot();
  if (after.filePath !== filePath || after.documentGeneration !== snapshot.documentGeneration) {
    return { kind: "skipped", reason: "stale-read" };
  }

  const applied = applyDocumentContent(
    ports.document,
    after,
    normalizeLineEndings(disk.markdown),
    normalizeLineEndings(disk.markdown),
  );
  if (!applied) return { kind: "skipped", reason: "document-busy" };
  adoptCommittedSave({ filePath, markdown: disk.markdown, version: disk.version });
  return { kind: "refreshed", filePath };
}

/** 用户选择「保留草稿」：什么都不写，仅结束本次审阅。 */
export function dismissConflictReview(): void {
  reviewing = null;
}

async function reconcileOnce(ports: DocumentDiskSyncPorts): Promise<DocumentDiskSyncResult> {
  const snapshot = ports.document.getSnapshot();
  const filePath = snapshot.filePath;
  if (!filePath) return { kind: "skipped", reason: "untitled" };
  const current = baseline;
  if (!current || current.filePath !== filePath) {
    return { kind: "skipped", reason: "no-baseline" };
  }
  if (ports.isSaveInFlight()) return { kind: "skipped", reason: "save-in-flight" };

  const observedVersion = current.version;
  const disk = await readDiskSafely(ports, filePath);
  if (disk === undefined) return { kind: "skipped", reason: "read-failed" };

  // 读取是异步的：期间可能已经切文档、输入、或有一次保存推进了基线。
  // 这些都是「本次读取已过期」的信号，必须整轮放弃，绝不用过期快照覆盖新内容。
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
    });
    return { kind: "conflict", filePath, reason: decision.reason };
  }

  const diskMarkdown = normalizeLineEndings(decision.disk.markdown);
  if (decision.kind === "refresh") {
    // 缓冲区干净时「基线」也要在文档状态机里前进（savedMarkdown = 磁盘文本），
    // 否则刷新后仍会被算成 dirty。
    if (!applyDocumentContent(ports.document, after, diskMarkdown, diskMarkdown)) {
      return { kind: "skipped", reason: "document-busy" };
    }
    adoptCommittedSave({ filePath, markdown: diskMarkdown, version: decision.disk.version });
    return { kind: "refreshed", filePath };
  }

  const mergedMarkdown = normalizeLineEndings(decision.markdown);
  if (!applyDocumentContent(ports.document, after, mergedMarkdown, diskMarkdown)) {
    return { kind: "skipped", reason: "document-busy" };
  }
  // 基线推进到磁盘文本：剩下的 `merged !== disk` 部分仍是未保存草稿。
  adoptCommittedSave({ filePath, markdown: diskMarkdown, version: decision.disk.version });
  return { kind: "merged", filePath };
}

/**
 * 用 `replaceDocument` 落地外部内容。
 *
 * 复用宿主的「同一篇文档重装载」声明（`replaceIntent: "same"`），因此渲染层会保留
 * 选区/视口；`savedMarkdown` 单独给出，才能在合并后继续把未保存草稿标记为 dirty。
 */
function applyDocumentContent(
  document: DocumentState,
  current: DocumentSnapshot,
  markdown: string,
  savedMarkdown: string,
): boolean {
  if (
    normalizeLineEndings(current.markdown) === markdown &&
    normalizeLineEndings(current.savedMarkdown) === savedMarkdown
  ) {
    return true;
  }
  const result = document.replaceDocument(
    {
      markdown,
      savedMarkdown,
      filePath: current.filePath,
      mode: current.mode,
      replaceIntent: "same",
    },
    { kind: "command", commandId: "file.externalChange" },
  );
  return result.status === "applied" || result.status === "noop";
}

function openReviewOnce(ports: DocumentDiskSyncPorts, review: ExternalConflictReview): void {
  const key = `${review.filePath}\u0000${review.reason}\u0000${review.disk?.version ?? "missing"}`;
  if (reviewing?.key === key) return;
  reviewing = { key };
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
