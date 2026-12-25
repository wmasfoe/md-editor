/**
 * @file authorization.test.ts
 * @description 授权账本契约：范围绑定、过期、一次性。
 *
 * 这是「MCP 桥不会变成文件系统通道」的第一道闸：授权一旦与当前文档/版本/选区不一致，
 * 唯一的结果就是拒绝，且记录不保留。
 */
import { describe, expect, it } from "vitest";
import {
  createSelectionAuthorizations,
  SELECTION_AUTHORIZATION_TTL_MS,
  type SelectionAuthorizationScope,
} from "../../src/mcp/authorization";

function scope(overrides: Partial<SelectionAuthorizationScope> = {}): SelectionAuthorizationScope {
  return {
    windowLabel: "main",
    clientId: "editor-test",
    documentId: "file:abc12345",
    documentGeneration: 3,
    contentRevision: 12,
    from: 10,
    to: 18,
    originalText: "original",
    ...overrides,
  };
}

describe("selection authorizations", () => {
  it("授权后可在同一范围内消费一次", () => {
    const store = createSelectionAuthorizations();
    store.grant(scope(), { id: "auth-1", now: 1_000 });
    expect(store.consume("auth-1", scope(), 1_500)).toMatchObject({ ok: true });
    // 一次性：第二次必然 unknown。
    expect(store.consume("auth-1", scope(), 1_500)).toEqual({ ok: false, reason: "unknown" });
    expect(store.size()).toBe(0);
  });

  it("换文档/版本后失效（不再可被消费）", () => {
    const store = createSelectionAuthorizations();
    store.grant(scope(), { id: "auth-1", now: 1_000 });
    expect(store.consume("auth-1", scope({ documentGeneration: 4 }), 1_100)).toEqual({
      ok: false,
      reason: "document",
    });

    store.grant(scope(), { id: "auth-2", now: 1_000 });
    expect(store.consume("auth-2", scope({ contentRevision: 13 }), 1_100)).toEqual({
      ok: false,
      reason: "document",
    });
    expect(store.size()).toBe(0);
  });

  it("选区范围或原文变化后失效", () => {
    const store = createSelectionAuthorizations();
    store.grant(scope(), { id: "auth-1", now: 1_000 });
    expect(store.consume("auth-1", scope({ to: 19 }), 1_100)).toEqual({
      ok: false,
      reason: "selection",
    });

    store.grant(scope(), { id: "auth-2", now: 1_000 });
    expect(store.consume("auth-2", scope({ originalText: "originaL" }), 1_100)).toEqual({
      ok: false,
      reason: "selection",
    });
  });

  it("过期授权不可用，且过期记录会被清理", () => {
    const store = createSelectionAuthorizations();
    store.grant(scope(), { id: "auth-1", now: 1_000 });
    expect(store.consume("auth-1", scope(), 1_000 + SELECTION_AUTHORIZATION_TTL_MS)).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(store.size()).toBe(0);
  });

  it("validate 只校验不消费：同一份依据可以先问再动手", () => {
    const store = createSelectionAuthorizations();
    store.grant(scope(), { id: "auth-1", now: 1_000 });

    expect(store.validate("auth-1", scope(), 1_100)).toMatchObject({ ok: true });
    expect(store.size()).toBe(1);
    // 依据不成立时也照旧给出明确原因，且记录仍然保留（判断交给调用方）。
    expect(store.validate("auth-1", scope({ to: 19 }), 1_100)).toEqual({
      ok: false,
      reason: "selection",
    });
    expect(store.size()).toBe(1);
    // 真正动手时再用 consume：一次性语义仍只由它兜住。
    expect(store.consume("auth-1", scope(), 1_100)).toMatchObject({ ok: true });
    expect(store.size()).toBe(0);
  });

  it("clear 之后所有授权失效（桥关闭 / 窗口销毁）", () => {
    const store = createSelectionAuthorizations();
    store.grant(scope(), { id: "auth-1", now: 1_000 });
    store.clear();
    expect(store.consume("auth-1", scope(), 1_100)).toEqual({ ok: false, reason: "unknown" });
  });

  it("可配置更短的 TTL（测试与后续策略调整用）", () => {
    const store = createSelectionAuthorizations({ ttlMs: 50 });
    store.grant(scope(), { id: "auth-1", now: 1_000 });
    expect(store.consume("auth-1", scope(), 1_060)).toEqual({ ok: false, reason: "expired" });
  });
});
