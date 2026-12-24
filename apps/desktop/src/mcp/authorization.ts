/**
 * @file authorization.ts
 * @description 一次「读取选区」授权的账本：**范围绑定 + 过期 + 一次性**。
 *
 * 授权的语义边界（不要把 MCP 桥做成整篇文档或文件系统通道）：
 * - 绑定**当前应用窗口 + 当前文档身份 + 文档代际 + 内容版本 + 精确选区范围 + 选中原文**；
 *   换文档、改文本、换选区都会让旧授权自动失效，不需要额外的「作废」广播；
 * - 有效期有限（默认 10 分钟），到期即不可用；
 * - 一次性：提交替换时消费掉，之后同一个 id 不能再用第二次。
 *
 * 只有读取流程会建立授权（用户在 Inkpoint 里点「允许」）。提交替换不会新建授权。
 */

/** 授权绑定范围的完整依据。 */
export interface SelectionAuthorizationScope {
  /** 只有主窗口有编辑器权威；写入后用于交叉校验。 */
  readonly windowLabel: string;
  /** 稳定文档身份（不是文件路径本身）。 */
  readonly documentId: string;
  readonly clientId: string;
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly from: number;
  readonly to: number;
  /** 授权时该范围里的原文：提交与落地两层都要逐字符比对。 */
  readonly originalText: string;
}

export interface SelectionAuthorization extends SelectionAuthorizationScope {
  readonly id: string;
  readonly grantedAt: number;
}

export const SELECTION_AUTHORIZATION_TTL_MS = 10 * 60 * 1000;

export type AuthorizationRejectionReason =
  /** 从未授权、已被消费或已因关闭/切文档被清空。 */
  | "unknown"
  | "expired"
  /** 窗口、文档身份或文档版本变了。 */
  | "document"
  /** 选区范围或选中原文变了。 */
  | "selection";

export type AuthorizationCheck =
  | { readonly ok: true; readonly authorization: SelectionAuthorization }
  | { readonly ok: false; readonly reason: AuthorizationRejectionReason };

export interface SelectionAuthorizations {
  /** 登记一次授权（读取获批后调用）。 */
  grant(
    scope: SelectionAuthorizationScope,
    options: {
      readonly id: string;
      readonly now: number;
    },
  ): SelectionAuthorization;
  /** 校验但不消费：用于判断「这一步需不需要真正的一次性动作」。 */
  validate(id: string, current: SelectionAuthorizationScope, now: number): AuthorizationCheck;
  /** 校验并消费（一次性）：无论成功与否都不再保留该记录。 */
  consume(id: string, current: SelectionAuthorizationScope, now: number): AuthorizationCheck;
  /** 清空全部授权（桥关闭、窗口销毁时调用）。 */
  clear(): void;
  /** 当前仍持有的记录数（用于测试与诊断）。 */
  size(): number;
}

function sameScope(left: SelectionAuthorizationScope, right: SelectionAuthorizationScope): boolean {
  return (
    left.windowLabel === right.windowLabel &&
    left.documentId === right.documentId &&
    left.clientId === right.clientId &&
    left.documentGeneration === right.documentGeneration &&
    left.contentRevision === right.contentRevision
  );
}

function sameSelection(
  left: SelectionAuthorizationScope,
  right: SelectionAuthorizationScope,
): boolean {
  return (
    left.from === right.from && left.to === right.to && left.originalText === right.originalText
  );
}

/**
 * 创建授权账本。
 *
 * 一次性由 `consume` 独立兜住：`validate` 只回答「此刻这份依据还成立吗」，绝不删除记录，
 * 所以任何「判断要不要真的动手」的分支都可以放心先问一次，不会把授权白白烧掉。
 */
export function createSelectionAuthorizations(
  options: { readonly ttlMs?: number } = {},
): SelectionAuthorizations {
  const ttlMs = options.ttlMs ?? SELECTION_AUTHORIZATION_TTL_MS;
  const records = new Map<string, SelectionAuthorization>();

  function pruneExpired(now: number): void {
    for (const [id, authorization] of records) {
      if (now - authorization.grantedAt >= ttlMs) records.delete(id);
    }
  }

  /** 只读校验：先取出记录再清理，过期的授权才能明确回报 `expired`。 */
  function validate(
    id: string,
    current: SelectionAuthorizationScope,
    now: number,
  ): AuthorizationCheck {
    const authorization = records.get(id);
    pruneExpired(now);
    if (!authorization) {
      return { ok: false, reason: "unknown" };
    }
    if (now - authorization.grantedAt >= ttlMs) {
      return { ok: false, reason: "expired" };
    }
    if (!sameScope(authorization, current)) {
      return { ok: false, reason: "document" };
    }
    if (!sameSelection(authorization, current)) {
      return { ok: false, reason: "selection" };
    }
    return { ok: true, authorization };
  }

  return {
    grant(scope, grantOptions) {
      pruneExpired(grantOptions.now);
      const authorization: SelectionAuthorization = Object.freeze({
        ...scope,
        id: grantOptions.id,
        grantedAt: grantOptions.now,
      });
      records.set(authorization.id, authorization);
      return authorization;
    },
    validate,
    consume(id, current, now) {
      // 失败也删：过期与不匹配的授权不该有任何残留机会。
      const check = validate(id, current, now);
      records.delete(id);
      return check;
    },
    clear() {
      records.clear();
    },
    size() {
      return records.size;
    },
  };
}
