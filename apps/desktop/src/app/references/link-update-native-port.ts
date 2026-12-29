/**
 * @file link-update-native-port.ts
 * @description 链接修复的**宿主端口契约**与桌面端默认实现。
 *
 * 三个消费方共用这里的类型，避免「apply 依赖 journal 的类型、journal 又依赖 apply 的端口」形成环：
 * - `link-update-apply.ts`：读取 → 磁盘批量写 → buffer 写入 → 通知索引；
 * - `link-update-journal.ts`：撤销时按 `expectedVersion` 批量恢复磁盘、按 after 比对恢复 buffer；
 * - `stores/link-update-store.ts`：把端口接到真实宿主（文件服务 + 编辑器 port + 引用索引）。
 *
 * 原生层负责校验工作区、实际文件身份及字节版本；
 * 打开文档的写入只能走 `applyExternalEdit` 的外部编辑预留协议（PRD §4.4）。
 */

import { type FileService } from "@md-editor/file-system";
import type { EditorRendererPortsAccess } from "@md-editor/app-ui";
import { applyWorkspaceTextEdits, prepareWorkspaceTextEdit } from "../../desktop/file-adapter";
import type { WorkspaceTextEditPayload, WorkspaceTextEditResult } from "../../types";
import type { DocumentWriteTicket } from "../runtime/document-edit-lock";
import { writePathKey } from "../runtime/window-operation-coordinator";
import { documentEditLock, runtime } from "../runtime/editor-runtime";

/** 打开文档的当前快照（编辑器 port 提供的唯一事实来源）。 */
export interface LinkUpdateOpenDocument {
  readonly path: string;
  readonly markdown: string;
  readonly generation: number;
  readonly contentRevision: number;
  readonly isDirty?: boolean;
}

/** 磁盘文档读取结果：原始正文 + 内容版本令牌。 */
export interface LinkUpdateClosedDocument {
  readonly path?: string;
  readonly identity?: string;
  readonly markdown: string;
  readonly version: string;
}

/**
 * 打开文档的写入结果（**终态**）。
 *
 * 只有终态 `applied` / `noop` 才是 `applied`；`queued-composition` 不是结论，端口会按同一
 * `operationId` 等到 `settled` 终态再判定。`stale` / `cancelled` / `reconcile-required`
 * 等一律归一为 `skipped`——调用方只需要知道 buffer 有没有被改。
 */
export type LinkUpdateBufferApplyStatus = "applied" | "skipped";

/** 应用与撤销共用的宿主端口（`markDocumentsChanged` 由连接层额外注入）。 */
export interface LinkUpdateDocumentPorts {
  readonly getOpenDocument: () => LinkUpdateOpenDocument | null;
  readonly getWriteSignal?: (path: string) => AbortSignal;
  readonly captureWrite?: (path: string) => DocumentWriteTicket;
  readonly getPathEpoch?: () => number;
  readonly pathChangedSince?: (path: string, epoch: number) => boolean;
  readonly readClosedDocument: (path: string) => Promise<LinkUpdateClosedDocument>;
  readonly writeClosedDocuments: (
    edits: readonly WorkspaceTextEditPayload[],
    signals?: ReadonlyMap<string, AbortSignal | undefined>,
  ) => Promise<WorkspaceTextEditResult>;
  /**
   * 改写打开文档的 buffer，返回**终态**结果。
   *
   * 组合输入期间渲染器会先返回 `queued-composition`：这里用同一 `operationId` 等待
   * `settled`，调用方（应用 / 撤销）因此只在内容真正落地后才记账。
   */
  readonly applyOpenDocument: (
    markdown: string,
    expected?: LinkUpdateOpenDocument,
    signals?: readonly AbortSignal[],
  ) => Promise<LinkUpdateBufferApplyStatus>;
  readonly markDocumentsChanged: (paths: readonly string[]) => void;
}

/** 桌面端默认端口的构造输入。 */
export interface DesktopLinkUpdatePortsInput {
  readonly fileService: FileService;
  /** 当前工作区根目录；未打开文件夹时为 `null`。 */
  readonly getWorkspaceRoot: () => string | null;
  /** 编辑器渲染器端口访问（`useEditorUiActions().getRendererPorts`）。 */
  readonly getRendererPorts: () => EditorRendererPortsAccess;
}

/** 桌面端默认端口（不含 `markDocumentsChanged`：它属于引用索引 store 的职责）。 */
export type DesktopLinkUpdatePorts = Omit<LinkUpdateDocumentPorts, "markDocumentsChanged">;

/** Keep canonical and alias paths leased through settlement, including any per-file undo retry. */
export function createLinkNativeWriteScope(write: LinkUpdateDocumentPorts["writeClosedDocuments"]) {
  const held = new Set<string>();
  const releases: (() => void)[] = [];
  const writeClosedDocuments: LinkUpdateDocumentPorts["writeClosedDocuments"] = async (
    edits,
    signals,
  ) => {
    const paths = new Set(
      edits.flatMap(({ path, sourcePath }) => (sourcePath ? [path, sourcePath] : [path])),
    );
    const targets = [...paths].map((path) => ({ path, signal: signals?.get(path) }));
    if (
      !targets.every(
        ({ path, signal }) => signal && documentEditLock.isCurrentWrite({ path, signal }),
      )
    ) {
      return writeAdmissionFailure(edits);
    }
    const pending = targets.flatMap(({ path, signal }) =>
      signal && !held.has(writePathKey(path)) ? [{ path, signal }] : [],
    );
    if (pending.length) {
      const release = documentEditLock.beginNativeWrite(pending);
      if (!release) return writeAdmissionFailure(edits);
      for (const { path } of pending) held.add(writePathKey(path));
      releases.push(release);
    }
    return write(edits);
  };
  return {
    writeClosedDocuments,
    releaseWriteAdmission() {
      for (const release of releases.splice(0)) release();
      held.clear();
    },
  };
}

/** Wrap host ports with a single native write lease scope and live workspace guard. */
export function createScopedLinkUpdatePorts(
  base: LinkUpdateDocumentPorts,
  isWorkspaceCurrent: () => boolean,
) {
  function ensureWorkspace() {
    if (!isWorkspaceCurrent()) throw new Error("The link repair workspace changed.");
  }
  const writeScope = createLinkNativeWriteScope(base.writeClosedDocuments);
  const ports: LinkUpdateDocumentPorts = {
    ...base,
    readClosedDocument(path) {
      ensureWorkspace();
      return base.readClosedDocument(path);
    },
    writeClosedDocuments(edits, signals) {
      ensureWorkspace();
      return writeScope.writeClosedDocuments(edits, signals);
    },
    applyOpenDocument(markdown, expected, signals) {
      ensureWorkspace();
      return base.applyOpenDocument(markdown, expected, signals);
    },
    markDocumentsChanged(paths) {
      if (isWorkspaceCurrent()) base.markDocumentsChanged(paths);
    },
  };
  return { ports, releaseWriteAdmission: writeScope.releaseWriteAdmission };
}

function writeAdmissionFailure(
  edits: readonly WorkspaceTextEditPayload[],
): WorkspaceTextEditResult {
  return {
    applied: [],
    failure: {
      path: edits[0]?.path ?? "",
      phase: "admission",
      code: "source-locked-or-busy",
    },
    rollback: null,
  };
}

/** 外部编辑操作的单调序列号：一次进程内不重复即可，渲染器只把它当身份。 */
let nextExternalEditSequence = 1;

/**
 * 创建桌面端默认端口。
 *
 * 原生准备从同一文件句柄获取正文、版本和目标身份，写入走原生批量命令，
 * 打开文档写入走 `applyExternalEdit` 并带上当前代际与内容版本；组合输入排队时等到同一
 * `operationId` 的 `settled` 终态，绝不把「已排队」当成「已跳过」。
 */
export function createDesktopLinkUpdatePorts(
  input: DesktopLinkUpdatePortsInput,
): DesktopLinkUpdatePorts {
  const { fileService, getWorkspaceRoot, getRendererPorts } = input;

  return {
    getWriteSignal: documentEditLock.fileSignal,
    captureWrite: documentEditLock.captureWrite,
    getPathEpoch: documentEditLock.getPathEpoch,
    pathChangedSince: documentEditLock.pathChangedSince,
    getOpenDocument() {
      const snapshot = runtime.document.getSnapshot();
      if (!snapshot.filePath) return null;
      return {
        path: snapshot.filePath,
        markdown: snapshot.markdown,
        generation: snapshot.documentGeneration,
        contentRevision: snapshot.contentRevision,
        isDirty: snapshot.isDirty,
      };
    },
    async readClosedDocument(path) {
      const root = getWorkspaceRoot();
      if (!root) throw new Error("Workspace is not open.");
      const prepared = prepareWorkspaceTextEdit(root, path);
      if (prepared) return prepared;
      // Browser fixtures use the workspace reader in the absence of native IPC.
      if (!fileService.readWorkspaceMarkdownFile) {
        throw new Error("Workspace reads are unavailable.");
      }
      const document = await fileService.readWorkspaceMarkdownFile(root, path);
      // 没有版本令牌就无法在 rename 前复验磁盘：宁可不写，也不做无基线覆盖。
      if (!document.version) {
        throw new Error(`Workspace reader did not report a content version for ${path}.`);
      }
      return { path: document.filePath, markdown: document.markdown, version: document.version };
    },
    writeClosedDocuments(edits) {
      const root = getWorkspaceRoot();
      if (!root) return Promise.reject(new Error("Workspace is not open."));
      return applyWorkspaceTextEdits(root, edits);
    },
    async applyOpenDocument(markdown, expected, signals = []) {
      const access = getRendererPorts();
      if (access.status !== "available") return "skipped";
      const snapshot = runtime.document.getSnapshot();
      if (
        expected &&
        (snapshot.documentGeneration !== expected.generation ||
          snapshot.contentRevision !== expected.contentRevision ||
          snapshot.markdown !== expected.markdown ||
          !snapshot.filePath ||
          writePathKey(snapshot.filePath) !== writePathKey(expected.path))
      )
        return "skipped";
      if (signals.some((signal) => signal.aborted)) return "skipped";
      const operationId = `desktop:link-update:${nextExternalEditSequence++}`;
      const lifetime = new AbortController();
      const abort = () => lifetime.abort();
      for (const signal of signals) signal.addEventListener("abort", abort, { once: true });
      try {
        const submission = access.ports.applyExternalEdit({
          operationId,
          markdown,
          expectedGeneration: snapshot.documentGeneration,
          expectedContentRevision: snapshot.contentRevision,
          selection: "preserve-offset-clamped",
          signal: lifetime.signal,
        });
        // `queued-composition` 只表示「等组合输入结束」，不是结论：不等待就会在内容稍后落地时
        // 被误判成 skipped，于是 journal 缺条目、索引也不重扫。按同一 operationId 等真实终态。
        const result =
          submission.status === "queued-composition" ? await submission.settled : submission;
        // 终态必须属于这次提交：别人的成功/失败都不能算到我们头上。
        if (result.operationId !== operationId) return "skipped";
        return result.status === "applied" || result.status === "noop" ? "applied" : "skipped";
      } finally {
        for (const signal of signals) signal.removeEventListener("abort", abort);
      }
    },
  };
}
