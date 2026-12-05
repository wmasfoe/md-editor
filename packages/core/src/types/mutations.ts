/**
 * @fileoverview 变更来源与变更结果模型
 *
 * 定义所有导致文档状态发生跃迁的操作来源（渲染器编辑、外部命令等）
 * 以及乐观并发锁判定结果（成功、繁忙、陈旧冲突、重入拒绝）。
 */

import type { DocumentReplaceIntent, DocumentSnapshot, EditorMode } from "./snapshot.ts";
import type { DocumentStateEvent } from "./transitions.ts";
import type { Markdown } from "@md-editor/shared";

/**
 * 来源于 CodeMirror 渲染器视图内部的用户直接输入或编辑操作
 */
export type RendererMutationOrigin = {
  readonly kind: "renderer";
  /** 发生编辑的渲染器客户端标识 */
  readonly clientId: string;
  /** 渲染器内部事务序号 */
  readonly sequence: number;
};

/**
 * 来源于外部命令系统（如命令面板、工具栏按钮、快捷键格式化或 AI 补全）的变更
 */
export type CommandMutationOrigin = {
  readonly kind: "command";
  /** 触发的命令唯一标识 (例如 "format.bold", "file.save") */
  readonly commandId: string;
};

/**
 * 文档状态跃迁的来源联合类型
 */
export type DocumentMutationOrigin = RendererMutationOrigin | CommandMutationOrigin;

/**
 * 状态机正处于繁忙状态（例如正在执行独占式外部编辑预留令牌）
 */
export type MutationBusyResult = {
  readonly status: "busy";
  /** 当前独占锁的活跃操作 ID */
  readonly activeOperationId: string;
};

/**
 * 状态机发生重入拒绝（禁止在事件监听器回调中同步触发二次写入）
 */
export type MutationRejectedResult = {
  readonly status: "rejected";
  readonly reason: "listener-reentrancy";
};

/**
 * 乐观锁版本过期：调用方传入的预期代际或版本号与当前状态机不匹配
 */
export type MutationStaleResult = {
  readonly status: "stale";
  readonly actualGeneration: number;
  readonly actualStateRevision: number;
  readonly actualContentRevision: number;
};

/**
 * 变更操作执行结果联合类型
 */
export type DocumentMutationResult =
  | {
      readonly status: "applied";
      readonly snapshot: DocumentSnapshot;
      readonly event: DocumentStateEvent;
    }
  | { readonly status: "noop"; readonly snapshot: DocumentSnapshot }
  | MutationBusyResult
  | MutationRejectedResult
  | MutationStaleResult;

/**
 * 整篇替换文档输入参数
 */
export interface ReplaceDocumentInput {
  readonly markdown: Markdown;
  readonly savedMarkdown?: Markdown;
  readonly filePath?: string | null;
  readonly mode?: EditorMode;
  /**
   * 本次替换的文档身份声明；缺省视为 `"different"`（fail-safe，宁归零不保留错位视口）。
   * 只有宿主确知「这是同一篇文档的重新装载」时才可声明 `"same"`。
   */
  readonly replaceIntent?: DocumentReplaceIntent;
}

/**
 * 「同一篇文档」的外部内容核对输入。
 *
 * 与 {@link ReplaceDocumentInput} 的差别是**文档身份不变**：不递增 `documentGeneration`，
 * 只把正文与「上一次落盘的文本」一起前进，渲染层据此把改动落成局部事务
 * （保住选区、视口与已有撤销栈）。`expected*` 是读取磁盘时的观测值：读取是异步的，
 * 期间任何本地编辑/换文档都会让这一轮核对过期，绝不能拿过期快照覆盖新内容。
 */
export interface ReconcileExternalContentInput {
  /** 核对后的正文（草稿 + 磁盘改动） */
  readonly markdown: Markdown;
  /** 新的磁盘基线文本；缺省等于 `markdown`（缓冲区干净时的刷新） */
  readonly savedMarkdown?: Markdown;
  /** 读取磁盘时的文档代际 */
  readonly expectedGeneration: number;
  /** 读取磁盘时的内容版本 */
  readonly expectedContentRevision: number;
}

/**
 * 更新文档物理路径输入参数（含并发校验）
 */
export interface SetDocumentPathInput {
  readonly filePath: string | null;
  readonly expectedGeneration: number;
  readonly expectedStateRevision: number;
  readonly origin: DocumentMutationOrigin;
}
