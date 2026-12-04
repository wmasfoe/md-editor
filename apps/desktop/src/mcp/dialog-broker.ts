/**
 * @file dialog-broker.ts
 * @description Inkpoint 内**人类决定**的入口：读取授权审批与替换评审对话框。
 *
 * 设计要点（决定了「评审前绝不改文档」能否被验证）：
 * - 桥一次只处理一个对话框请求（单客户端 + 单主窗口），第二个请求得到 `busy`，
 *   而不是排队堆积出一串没人看的弹窗；
 * - 客户端等待有期限（`deadlineMs`）。期限到了只影响**客户端的回答**（返回 `timeout`，
 *   调用方据此返回 `authorization-timeout` / `pending-review`），对话框本身继续开着：
 *   用户在 Inkpoint 里的决定永远有效，绝不会因为客户端超时而丢按钮；
 * - `onDecision` 对期限内与迟到的决定都恰好调用一次，`outcome` 只反映期限内的决定；
 * - 文档切换/桥关闭/窗口销毁时 `dismissAll` 撤销对话框，等待方拿到 `dismissed`：这是
 *   「谁也决定不了」的作废，必须与「用户没来得及回应」的 `timeout` 区分开，否则调用方
 *   会把已经关掉的评审说成「仍然开着」，或把作废的审批说成「用户没批准」。
 *
 * 本模块不依赖 React 之外的东西：UI 通过 `subscribe` + `getSnapshot` 订阅（`useSyncExternalStore`）。
 */

export type McpDialogKind = "selection-access" | "replacement-review";

/** 读取授权的审批请求：只暴露「要读多少字、哪篇文档」，不预先泄露内容。 */
export interface SelectionAccessRequest {
  readonly id: string;
  readonly documentTitle: string;
  readonly selectionLength: number;
}

/** 替换评审请求：原文与提议文本都要展示（评审本身就是披露）。 */
export interface SelectionReplacementReviewRequest {
  readonly id: string;
  readonly documentTitle: string;
  readonly original: string;
  readonly replacement: string;
}

export type McpDialogRequest =
  | { readonly kind: "selection-access"; readonly request: SelectionAccessRequest }
  | { readonly kind: "replacement-review"; readonly request: SelectionReplacementReviewRequest };

/** UI 快照：`request === null` 表示没有打开的对话框。 */
export interface McpDialogSnapshot {
  readonly request: McpDialogRequest | null;
  /** 客户端已经等超时了（对话框仍在，用户决定仍然有效）。 */
  readonly clientTimedOut: boolean;
}

/**
 * 对话框的结局：用户的决定、期限内无人回应的 `timeout`（对话框仍开着），
 * 或 Inkpoint 主动撤销的 `dismissed`（换文档 / 关桥 / 窗口销毁，对话框已关闭）。
 */
export type McpDialogOutcome<TDecision> = TDecision | "timeout" | "dismissed";

export type McpDialogOpenResult<TDecision> =
  | {
      readonly status: "opened";
      /** 期限内的结局；`"timeout"` 表示期限内无人回应（对话框保持打开）。 */
      readonly outcome: Promise<McpDialogOutcome<TDecision>>;
    }
  | { readonly status: "busy" };

export interface OpenMcpDialogInput<TDecision> {
  readonly request: McpDialogRequest;
  readonly deadlineMs: number;
  /** 用户决定回调：期限内与迟到都会调用一次（迟到时 `outcome` 已经返回 `timeout`）。 */
  readonly onDecision: (decision: TDecision) => void;
}

export interface McpDialogBroker {
  subscribe(listener: () => void): () => void;
  getSnapshot(): McpDialogSnapshot;
  /**
   * 当前是否已有一个对话框在等人类决定。
   *
   * `open` 的 `busy` 判定与它同一事实源。调用方在**产生不可逆副作用之前**（例如消费
   * 一次性授权）先问一声，否则被拒的 `open` 会白白烧掉那张凭证。
   */
  isBusy(): boolean;
  open<TDecision>(input: OpenMcpDialogInput<TDecision>): McpDialogOpenResult<TDecision>;
  /** UI 调用：把用户在对话框里的决定交给打开方。 */
  decide<TDecision>(decision: TDecision): boolean;
  /** 文档切换、桥关闭、窗口销毁：清空对话框并让等待方拿到 `dismissed`。 */
  dismissAll(): void;
}

const EMPTY_SNAPSHOT: McpDialogSnapshot = Object.freeze({
  request: null,
  clientTimedOut: false,
});

interface PendingDialog {
  readonly request: McpDialogRequest;
  readonly deadlineMs: number;
  readonly onDecision: (decision: unknown) => void;
  readonly resolveOutcome: (outcome: unknown | "timeout" | "dismissed") => void;
  /** 期限已过：`outcome` 已返回 `timeout`，但对话框仍等待用户决定。 */
  clientTimedOut: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

function clearTimer(dialog: PendingDialog): void {
  if (dialog.timer !== null) {
    clearTimeout(dialog.timer);
    dialog.timer = null;
  }
}

export function createMcpDialogBroker(): McpDialogBroker {
  const listeners = new Set<() => void>();
  let pending: PendingDialog | null = null;
  let snapshot: McpDialogSnapshot = EMPTY_SNAPSHOT;

  function emit(): void {
    snapshot = pending
      ? Object.freeze({ request: pending.request, clientTimedOut: pending.clientTimedOut })
      : EMPTY_SNAPSHOT;
    for (const listener of listeners) listener();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
    isBusy() {
      return pending !== null;
    },
    open<TDecision>(input: OpenMcpDialogInput<TDecision>): McpDialogOpenResult<TDecision> {
      if (pending) {
        return { status: "busy" };
      }
      let resolveOutcome!: (outcome: McpDialogOutcome<TDecision>) => void;
      const outcome = new Promise<McpDialogOutcome<TDecision>>((resolve) => {
        resolveOutcome = resolve;
      });
      const dialog: PendingDialog = {
        request: input.request,
        deadlineMs: input.deadlineMs,
        onDecision: input.onDecision as (decision: unknown) => void,
        resolveOutcome: resolveOutcome as (outcome: unknown | "timeout" | "dismissed") => void,
        clientTimedOut: false,
        timer: null,
      };
      dialog.timer = setTimeout(() => {
        if (pending !== dialog || dialog.clientTimedOut) return;
        dialog.clientTimedOut = true;
        dialog.timer = null;
        dialog.resolveOutcome("timeout");
        emit();
      }, input.deadlineMs);
      pending = dialog;
      emit();
      return { status: "opened", outcome };
    },
    decide<TDecision>(decision: TDecision): boolean {
      const dialog = pending;
      if (!dialog) return false;
      pending = null;
      clearTimer(dialog);
      // 先结算客户端（已超时则是 no-op），再执行用户决定对应的落地动作：
      // 迟到接受也必须真的改文档，否则「对话框还开着」就变成了假按钮。
      dialog.resolveOutcome(decision);
      dialog.onDecision(decision);
      emit();
      return true;
    },
    dismissAll() {
      const dialog = pending;
      if (!dialog) return;
      pending = null;
      clearTimer(dialog);
      // 作废不是「用户没来得及回应」：绝不伪造成 `timeout`，也不伪造成任何一种用户决定。
      dialog.resolveOutcome("dismissed");
      emit();
    },
  };
}
