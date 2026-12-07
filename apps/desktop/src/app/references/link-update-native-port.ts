/**
 * @file link-update-native-port.ts
 * @description 链接修复的**宿主端口契约**与桌面端默认实现。
 *
 * 三个消费方共用这里的类型，避免「apply 依赖 journal 的类型、journal 又依赖 apply 的端口」形成环：
 * - `link-update-apply.ts`：读取 → 磁盘批量写 → buffer 写入 → 通知索引；
 * - `link-update-journal.ts`：撤销时按 `expectedVersion` 批量恢复磁盘、按 after 比对恢复 buffer；
 * - `stores/link-update-store.ts`：把端口接到真实宿主（文件服务 + 编辑器 port + 引用索引）。
 *
 * 边界：原生命令只接受「路径 + 期望版本 + 全文」，不含任何链接语义；
 * 打开文档的写入只能走 `applyExternalEdit` 的外部编辑预留协议（PRD §4.4）。
 */

import { normalizePath, type FileService } from "@md-editor/file-system";
import type { EditorRendererPortsAccess } from "@md-editor/app-ui";
import { applyWorkspaceTextEdits } from "../../desktop/file-adapter";
import type { WorkspaceTextEditPayload, WorkspaceTextEditResult } from "../../types";
import { runtime } from "../runtime/editor-runtime";

/** 打开文档的当前快照（编辑器 port 提供的唯一事实来源）。 */
export interface LinkUpdateOpenDocument {
  readonly path: string;
  readonly markdown: string;
  readonly generation: number;
  readonly contentRevision: number;
}

/** 磁盘文档读取结果：原始正文 + 内容版本令牌。 */
export interface LinkUpdateClosedDocument {
  readonly markdown: string;
  readonly version: string;
}

/**
 * 打开文档的写入结果。
 *
 * 只有 `applied` 表示渲染器接受了这次外部编辑；`stale` / `queued-composition` /
 * `cancelled` 等一律归一为 `skipped`——调用方只需要知道 buffer 有没有被改。
 */
export type LinkUpdateBufferApplyStatus = "applied" | "skipped";

/** 应用与撤销共用的宿主端口（`markDocumentsChanged` 由连接层额外注入）。 */
export interface LinkUpdateDocumentPorts {
  readonly getOpenDocument: () => LinkUpdateOpenDocument | null;
  readonly readClosedDocument: (path: string) => Promise<LinkUpdateClosedDocument>;
  readonly writeClosedDocuments: (
    edits: readonly WorkspaceTextEditPayload[],
  ) => Promise<WorkspaceTextEditResult>;
  readonly applyOpenDocument: (markdown: string) => LinkUpdateBufferApplyStatus;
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

/** 外部编辑操作的单调序列号：一次进程内不重复即可，渲染器只把它当身份。 */
let nextExternalEditSequence = 1;

/**
 * 创建桌面端默认端口。
 *
 * 读取走 `readWorkspaceMarkdownFile`（工作区范围内、不授予资产目录），写入走原生批量命令，
 * 打开文档写入走 `applyExternalEdit` 并带上当前代际与内容版本。
 */
export function createDesktopLinkUpdatePorts(
  input: DesktopLinkUpdatePortsInput,
): DesktopLinkUpdatePorts {
  const { fileService, getWorkspaceRoot, getRendererPorts } = input;

  return {
    getOpenDocument() {
      const snapshot = runtime.document.getSnapshot();
      if (!snapshot.filePath) return null;
      return {
        path: normalizePath(snapshot.filePath),
        markdown: snapshot.markdown,
        generation: snapshot.documentGeneration,
        contentRevision: snapshot.contentRevision,
      };
    },
    async readClosedDocument(path) {
      const root = getWorkspaceRoot();
      if (!root) throw new Error("Workspace is not open.");
      if (!fileService.readWorkspaceMarkdownFile) {
        throw new Error("Workspace reads are unavailable.");
      }
      const document = await fileService.readWorkspaceMarkdownFile(root, path);
      // 没有版本令牌就无法在 rename 前复验磁盘：宁可不写，也不做无基线覆盖。
      if (!document.version) {
        throw new Error(`Workspace reader did not report a content version for ${path}.`);
      }
      return { markdown: document.markdown, version: document.version };
    },
    writeClosedDocuments(edits) {
      const root = getWorkspaceRoot();
      if (!root) return Promise.reject(new Error("Workspace is not open."));
      return applyWorkspaceTextEdits(root, edits);
    },
    applyOpenDocument(markdown) {
      const access = getRendererPorts();
      if (access.status !== "available") return "skipped";
      const snapshot = runtime.document.getSnapshot();
      const result = access.ports.applyExternalEdit({
        operationId: `desktop:link-update:${nextExternalEditSequence++}`,
        markdown,
        expectedGeneration: snapshot.documentGeneration,
        expectedContentRevision: snapshot.contentRevision,
        selection: "preserve-offset-clamped",
      });
      return result.status === "applied" || result.status === "noop" ? "applied" : "skipped";
    },
  };
}
