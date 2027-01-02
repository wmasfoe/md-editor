/**
 * @file desktop-host.ts
 * @description MCP 工具语义的桌面实现：把「读选区 / 提交替换」翻译成 Inkpoint 的
 * 授权账本、人类审批对话框与编辑器端口。
 *
 * 三条产品不变量在这里被真正兑现：
 * 1. **授权来自人**：读取必须先由用户在 Inkpoint 内允许；授权绑定窗口/文档/版本/选区原文，
 *    并会过期；
 * 2. **评审前不改文档**：提交只打开 diff 评审，唯一写入口是用户点「接受」后的
 *    `applySelectionReplacement`（单事务 + 独立历史 = 一步撤销）；
 * 3. **不接受过期依据**：授权建立时复核一次、提交入口复核一次、接受落地时由编辑器端口
 *    再复核一次（文档代际 + 内容版本 + 范围 + 原文 + IME 组合态）；
 * 4. **决定可见**：用户点了「接受」却没落地（stale / composing / 编辑器不可用）时，必须用
 *    应用内提示告知原因——客户端可能早已超时走了，而对话框已经从用户眼前关上。
 *
 * 保存路径完全不动：替换落地后文档变脏，仍由既有的手动保存链路处理（没有自动保存）。
 */

import type { DocumentSnapshot } from "@md-editor/core";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type {
  SelectionAuthorization,
  SelectionAuthorizations,
  SelectionAuthorizationScope,
} from "./authorization";
import { createDocumentIdentities, type DocumentIdentities } from "./document-identity";
import type { McpDialogBroker } from "./dialog-broker";
import {
  MAX_REPLACEMENT_LENGTH,
  type InkpointMcpHost,
  type InkpointSelectionContext,
  type InkpointToolOutcome,
} from "./tools";

/** 只有主窗口拥有编辑器权威（与 Rust 侧 `MAIN_WINDOW_LABEL` 对齐）。 */
export const MCP_EDITOR_WINDOW_LABEL = "main";

/**
 * 等待人类决定的预算。必须**明显小于** Rust 传输层的 55s 预算：
 * 传输层先超时的话，客户端收到的会是 HTTP 504 而不是可读的工具结局。
 */
export const HUMAN_DECISION_TIMEOUT_MS = 45_000;

/** 用户在 Inkpoint 里做出的决定没能落地时必须让他知道（不论客户端是否还在等）。 */
export type InkpointUserNotice = {
  readonly kind: "replacement-not-applied";
  /** 与工具结局同名，界面据此给出具体原因。 */
  readonly reason: "stale" | "composing" | "editor-unavailable";
};

export interface InkpointEditorAccess {
  readonly status: "available" | "unavailable";
  readonly ports: CodeMirrorEditorPorts | null;
}

export interface DesktopInkpointMcpHostDeps {
  readonly windowLabel?: string;
  readonly getSnapshot: () => DocumentSnapshot;
  readonly getEditSignal?: () => AbortSignal | undefined;
  readonly getEditorPorts: () => InkpointEditorAccess;
  readonly dialogs: McpDialogBroker;
  readonly authorizations: SelectionAuthorizations;
  /** 稳定文档身份：默认按本次会话随机分配（见 `document-identity.ts`）。 */
  readonly documentIdentities?: DocumentIdentities;
  /** 应用内提示入口（宿主不依赖 React/i18n，具体文案由接入层提供）。 */
  readonly notifyUser?: (notice: InkpointUserNotice) => void;
  readonly now?: () => number;
  readonly newId?: () => string;
  readonly decisionTimeoutMs?: number;
}

function messageForSelectionRejection(
  reason: "unknown" | "expired" | "document" | "selection",
): string {
  switch (reason) {
    case "expired":
      return "This selection authorization expired. Call read_active_selection again to ask the user for a fresh approval.";
    case "document":
      return "The document or its revision changed since the selection was authorized. Call read_active_selection again.";
    case "selection":
      return "The authorized selection range or its text changed. Call read_active_selection again.";
    default:
      return "This selection authorization is unknown or was already used. Call read_active_selection again.";
  }
}

/**
 * 展示用文档名：只有文件名，目录永不出现在工具结果里。
 *
 * 相关性用的稳定身份由 `document-identity.ts` 提供，与这里的展示名分开。
 */
function documentTitle(snapshot: DocumentSnapshot): string {
  if (snapshot.filePath === null) return "Untitled";
  const segments = snapshot.filePath.split(/[\\/]/u);
  return segments[segments.length - 1] || "Untitled";
}

function buildScope(
  windowLabel: string,
  documentId: string,
  selection: ReturnType<CodeMirrorEditorPorts["getSelectionSnapshot"]>,
): SelectionAuthorizationScope {
  return {
    windowLabel,
    documentId,
    clientId: selection.clientId,
    documentGeneration: selection.documentGeneration,
    contentRevision: selection.contentRevision,
    from: selection.from,
    to: selection.to,
    originalText: selection.text,
  };
}

function sameScope(left: SelectionAuthorizationScope, right: SelectionAuthorizationScope): boolean {
  return (
    left.windowLabel === right.windowLabel &&
    left.documentId === right.documentId &&
    left.clientId === right.clientId &&
    left.documentGeneration === right.documentGeneration &&
    left.contentRevision === right.contentRevision &&
    left.from === right.from &&
    left.to === right.to &&
    left.originalText === right.originalText
  );
}

const EDITOR_UNAVAILABLE_MESSAGE =
  "Inkpoint has no editor window ready right now. Ask the user to open Inkpoint with a document and try again.";

function editorUnavailable(): InkpointToolOutcome {
  return { status: "editor-unavailable", message: EDITOR_UNAVAILABLE_MESSAGE };
}

function noSelection(): InkpointToolOutcome {
  return {
    status: "no-selection",
    message:
      "The user has no non-empty selection in Inkpoint right now. Ask them to select the text to work on, then call read_active_selection again.",
  };
}

function staleAfterApproval(): InkpointToolOutcome {
  return {
    status: "stale",
    message:
      "The document or selection changed while the approval was being reviewed, so nothing was returned or authorized. Call read_active_selection again.",
  };
}

/**
 * 对话框被 Inkpoint 主动撤销（换文档 / 关桥 / 窗口销毁）。
 *
 * 必须与「用户没来得及回应」的 `timeout` 分开：这里的对话框已经关了，用户不再可能决定，
 * 客户端拿到的不能说成「等等用户就会批准/接受」。
 */
function voidedApproval(): InkpointToolOutcome {
  return {
    status: "voided",
    message:
      "Inkpoint closed the approval before the user decided (the document was switched, the local bridge was turned off, or the window was closed). Nothing was read or authorized; call read_active_selection again to start over.",
  };
}

function voidedReview(): InkpointToolOutcome {
  return {
    status: "voided",
    message:
      "Inkpoint closed the review before the user decided (the document was switched, the local bridge was turned off, or the window was closed). Nothing was written; call read_active_selection again to start over.",
  };
}

/** 桥一次只处理一个对话框：第二个请求得到 `busy`，而不是排队堆积出没人看的弹窗。 */
function busyReview(): InkpointToolOutcome {
  return {
    status: "busy",
    message:
      "Another Inkpoint approval or review is already open. Ask the user to finish it first.",
  };
}

interface DecisionDeferred<T> {
  readonly promise: Promise<T>;
  settle: (value: T) => void;
}

function defer<T>(): DecisionDeferred<T> {
  let settled = false;
  let resolver!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolver = resolve;
  });
  return {
    promise,
    settle(value) {
      if (settled) return;
      settled = true;
      resolver(value);
    },
  };
}

/** 创建桌面宿主。所有依赖显式注入，测试可以用假端口与假时钟。 */
export function createDesktopInkpointMcpHost(deps: DesktopInkpointMcpHostDeps): InkpointMcpHost {
  const now = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? (() => globalThis.crypto.randomUUID());
  const decisionTimeoutMs = deps.decisionTimeoutMs ?? HUMAN_DECISION_TIMEOUT_MS;
  const documentIdentities = deps.documentIdentities ?? createDocumentIdentities();
  const authorizationSignals = new WeakMap<SelectionAuthorization, AbortSignal>();
  const authorizationEditTokens = new WeakMap<SelectionAuthorization, string>();

  function canWrite(signal: AbortSignal | undefined): boolean {
    return !signal?.aborted && signal === deps.getEditSignal?.();
  }

  function documentIdFor(snapshot: DocumentSnapshot): string {
    return documentIdentities.idFor(snapshot);
  }

  /** 接受没落地时给用户一条应用内提示（客户端可能早已超时，用户却已看到对话框关闭）。 */
  function notifyNotApplied(status: InkpointToolOutcome["status"]): void {
    if (status !== "stale" && status !== "composing" && status !== "editor-unavailable") return;
    deps.notifyUser?.({ kind: "replacement-not-applied", reason: status });
  }

  function flushEditor(): InkpointEditorAccess {
    const access = deps.getEditorPorts();
    if (access.status === "available" && access.ports) {
      // 与既有命令入口一致：先把 WYSIWYG 里未提交的投影编辑（表格单元格等）刷进文档，
      // 否则读到的会是落后一步的选区/文本。
      access.ports.flushPendingEdits?.();
    }
    return access;
  }

  async function applyAcceptedReplacement(
    authorization: SelectionAuthorization,
    replacement: string,
  ): Promise<InkpointToolOutcome> {
    if (!canWrite(authorizationSignals.get(authorization))) {
      return {
        status: "stale",
        message:
          "Editing was locked after authorization. Request fresh approval before proposing another edit.",
      };
    }
    const access = flushEditor();
    if (access.status !== "available" || !access.ports) {
      return editorUnavailable();
    }
    const editAccessToken = authorizationEditTokens.get(authorization);
    const result = access.ports.applySelectionReplacement({
      clientId: authorization.clientId,
      documentGeneration: authorization.documentGeneration,
      contentRevision: authorization.contentRevision,
      from: authorization.from,
      to: authorization.to,
      originalText: authorization.originalText,
      replacement,
      ...(editAccessToken !== undefined ? { editAccessToken } : {}),
    });
    switch (result.status) {
      case "applied":
        return { status: "accepted", message: "accepted" };
      case "noop":
        return { status: "no-changes", message: "The replacement leaves the document unchanged." };
      case "stale":
        return {
          status: "stale",
          message:
            "The document, revision or original text changed before the user accepted, so the replacement was not applied. Call read_active_selection again.",
        };
      case "rejected":
        // `rejected` 是编辑器内部的“提交时撞上另一处文档变更 / 文档状态已变”，
        // 不是 MCP 语义里的“用户在评审框点了放弃”——不能原样回给客户端，
        // 更不能落进 default 报成“编辑器不可用”。按 stale 处理：让客户端重新读选区。
        return {
          status: "stale",
          message:
            "The editor could not commit the replacement because another document mutation was in progress or the document state changed. Call read_active_selection again.",
        };
      case "composing":
        return {
          status: "composing",
          message:
            "The editor is in the middle of an IME composition, so the replacement was not applied. Let the user finish typing, then propose again.",
        };
      default:
        return editorUnavailable();
    }
  }

  return {
    async readAuthorizedSelection(): Promise<InkpointToolOutcome> {
      const access = flushEditor();
      if (access.status !== "available" || !access.ports) {
        return editorUnavailable();
      }
      const snapshot = deps.getSnapshot();
      const selection = access.ports.getSelectionSnapshot();
      if (selection.text.length === 0) {
        return noSelection();
      }
      const requestedScope = buildScope(
        deps.windowLabel ?? MCP_EDITOR_WINDOW_LABEL,
        documentIdFor(snapshot),
        selection,
      );
      const editSignal = deps.getEditSignal?.();

      const opened = deps.dialogs.open<"allowed" | "denied">({
        request: {
          kind: "selection-access",
          request: {
            id: `${now()}`,
            documentTitle: documentTitle(snapshot),
            selectionLength: selection.text.length,
          },
        },
        deadlineMs: decisionTimeoutMs,
        // 读取的授权只在「期限内被允许」时才成立；迟到决定没有意义（此刻客户端已放弃），
        // 超时时会显式 dismissAll，因此这里不需要额外副作用。
        onDecision: () => {},
      });
      if (opened.status === "busy") {
        return busyReview();
      }

      const decision = await opened.outcome;
      if (decision === "timeout") {
        deps.dialogs.dismissAll();
        return {
          status: "authorization-timeout",
          message:
            "The user did not approve the selection read in time, so nothing was read. Ask them to approve in Inkpoint and call read_active_selection again.",
        };
      }
      if (decision === "dismissed") {
        // 对话框已被 Inkpoint 关掉（换文档/关桥/窗口销毁）：用户的决定不会再来了。
        return voidedApproval();
      }
      if (decision === "denied") {
        return {
          status: "authorization-declined",
          message:
            "The user declined to share the current selection. Do not retry on your own; ask them how they want to proceed.",
        };
      }

      // 审批期间用户可能已经改文档或换选区：只授权「此刻仍然一致」的那一份。
      const approvedAccess = flushEditor();
      if (approvedAccess.status !== "available" || !approvedAccess.ports) {
        return editorUnavailable();
      }
      const approvedSnapshot = deps.getSnapshot();
      const approvedSelection = approvedAccess.ports.getSelectionSnapshot();
      const approvedScope = buildScope(
        deps.windowLabel ?? MCP_EDITOR_WINDOW_LABEL,
        documentIdFor(approvedSnapshot),
        approvedSelection,
      );
      if (
        !sameScope(requestedScope, approvedScope) ||
        selection.editAccessToken !== approvedSelection.editAccessToken ||
        approvedSelection.text.length === 0
      ) {
        return staleAfterApproval();
      }

      const authorizationId = newId();
      const authorization = deps.authorizations.grant(approvedScope, {
        id: authorizationId,
        now: now(),
      });
      if (editSignal) authorizationSignals.set(authorization, editSignal);
      if (approvedSelection.editAccessToken !== undefined) {
        authorizationEditTokens.set(authorization, approvedSelection.editAccessToken);
      }
      const context: InkpointSelectionContext = {
        documentId: approvedScope.documentId,
        documentTitle: documentTitle(approvedSnapshot),
        isDirty: approvedSnapshot.isDirty,
        documentGeneration: approvedSnapshot.documentGeneration,
        contentRevision: approvedSnapshot.contentRevision,
        selection: {
          from: approvedScope.from,
          to: approvedScope.to,
          length: approvedSelection.text.length,
          text: approvedSelection.text,
        },
      };
      return { status: "authorized", authorizationId, context };
    },

    async submitReplacement(input): Promise<InkpointToolOutcome> {
      const access = flushEditor();
      if (access.status !== "available" || !access.ports) {
        return editorUnavailable();
      }
      if (input.replacement.length > MAX_REPLACEMENT_LENGTH) {
        return {
          status: "replacement-too-large",
          message: `Replacement text exceeds the ${MAX_REPLACEMENT_LENGTH} character limit.`,
        };
      }

      // 先确认评审真的能开，再校验/消费一次性授权。
      //
      // 授权账本是**一次性**的：先 `consume` 再发现对话框被占用，用户关掉另一个审批之后
      // 就必须重新申请一遍读取授权 —— 而 `busy` 的文案恰好是「先完成那个再重试」。
      // 在这里就返回也不会留下一个没人读的 deferred。
      if (deps.dialogs.isBusy()) {
        return busyReview();
      }

      // 入口复核（第一层）：授权必须与此刻的文档版本 + 选区原文一致。
      //
      // 这一步只读（validate）：一次性授权只在**真正打开评审**时才消费。与原文完全相同的
      // 空提议没有任何可评审的内容，不该把用户的那次授权烧掉 —— 否则客户端随后提交
      // 一个真提议时只能重新走一遍读取审批。
      const snapshot = deps.getSnapshot();
      const selection = access.ports.getSelectionSnapshot();
      const currentScope = buildScope(
        deps.windowLabel ?? MCP_EDITOR_WINDOW_LABEL,
        documentIdFor(snapshot),
        selection,
      );
      const check = deps.authorizations.validate(input.authorizationId, currentScope, now());
      if (!check.ok) {
        return {
          status: "authorization-invalid",
          message: messageForSelectionRejection(check.reason),
        };
      }
      if (!canWrite(authorizationSignals.get(check.authorization))) {
        return {
          status: "authorization-invalid",
          message:
            "Editing is locked or its authorization expired. Unlock editing and request fresh approval.",
        };
      }
      if (input.replacement === check.authorization.originalText) {
        return {
          status: "no-changes",
          message:
            "The proposed replacement is identical to the authorized selection, so there is nothing to review. Nothing was written; the same authorization still works for a different replacement.",
        };
      }

      const consumed = deps.authorizations.consume(input.authorizationId, currentScope, now());
      if (!consumed.ok) {
        return {
          status: "authorization-invalid",
          message: messageForSelectionRejection(consumed.reason),
        };
      }
      const authorization = consumed.authorization;

      const answer = defer<InkpointToolOutcome>();
      const opened = deps.dialogs.open<"accepted" | "discarded">({
        request: {
          kind: "replacement-review",
          request: {
            id: authorization.id,
            documentTitle: documentTitle(snapshot),
            original: authorization.originalText,
            replacement: input.replacement,
          },
        },
        deadlineMs: decisionTimeoutMs,
        onDecision: (decision) => {
          // 期限内与迟到的决定都走这里：迟到接受也必须真的落地（对话框还开着）。
          if (decision === "discarded") {
            answer.settle({
              status: "rejected",
              message: "The user discarded the proposal in Inkpoint. Nothing was written.",
            });
            return;
          }
          void applyAcceptedReplacement(authorization, input.replacement).then((outcome) => {
            // 落地失败（stale / composing / editor-unavailable）必须回到用户眼前：
            // 客户端可能已经超时走了，但对话框是用户点的「接受」，不能静默。
            notifyNotApplied(outcome.status);
            answer.settle(outcome);
          });
        },
      });
      if (opened.status === "busy") {
        // 防御：与上面的 `isBusy()` 之间没有 await，正常不可达；即使到达也不留下未结算的 deferred。
        const busy = busyReview();
        answer.settle(busy);
        return busy;
      }

      const outcome = await opened.outcome;
      if (outcome === "timeout") {
        // 真正的客户端超时：评审窗口保持打开，用户之后仍可接受或放弃，提案不会消失。
        return {
          status: "pending-review",
          message:
            "The user has not accepted the proposal yet; Inkpoint keeps the diff review open. Nothing is written until they accept.",
        };
      }
      if (outcome === "dismissed") {
        // 评审已被关闭（换文档/关桥/窗口销毁）：这里绝不能再说「评审仍然开着」。
        return voidedReview();
      }
      return answer.promise;
    },
  };
}
