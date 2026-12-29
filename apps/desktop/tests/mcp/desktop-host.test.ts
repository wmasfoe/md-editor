/**
 * @file desktop-host.test.ts
 * @description 本地 MCP 桥的**产品契约测试**：授权来自人、评审前不改文档、过期不落地。
 *
 * 每个用例都对应一条用户可见的承诺，而不是实现细节：
 * - 用户不点「允许」就一个字都不外泄；
 * - 用户不点「接受」就一个字符都不写入；
 * - 文档/版本/选区/原文变了，旧的授权与提议一律作废；
 * - 接受落地时把「依据」原样交给编辑器端口（复核在编辑器内部完成）。
 */
import { describe, expect, it, vi } from "vitest";
import type { DocumentSnapshot } from "@md-editor/core";
import type { CodeMirrorEditorPorts, SelectionReplacementRequest } from "@md-editor/editor";
import { createSelectionAuthorizations } from "../../src/mcp/authorization";
import { createDesktopInkpointMcpHost } from "../../src/mcp/desktop-host";
import { createMcpDialogBroker } from "../../src/mcp/dialog-broker";

interface HarnessState {
  clientId: string;
  markdown: string;
  filePath: string | null;
  documentGeneration: number;
  contentRevision: number;
  selection: { from: number; to: number; text: string; editAccessToken?: string };
}

interface Harness {
  readonly host: ReturnType<typeof createDesktopInkpointMcpHost>;
  readonly dialogs: ReturnType<typeof createMcpDialogBroker>;
  readonly authorizations: ReturnType<typeof createSelectionAuthorizations>;
  readonly applySelectionReplacement: ReturnType<typeof vi.fn>;
  readonly flushPendingEdits: ReturnType<typeof vi.fn>;
  readonly notifyUser: ReturnType<typeof vi.fn>;
  readonly setDocument: (patch: Partial<HarnessState>) => void;
  readonly setReplacementResult: (result: unknown) => void;
}

/**
 * 让公式里的 45s 只在这里出现一次：测试用极短预算，产品用 45s。
 *
 * 但预算必须比「模拟人点一下」的那个宏任务宽松得多（`flush()` 是一次 `setTimeout(0)`）：
 * 两者只差几毫秒时，并行跑满套件造成的定时器抖动会先把读取判成超时。
 */
const DECISION_TIMEOUT_MS = 50;

function createHarness(
  initial: Partial<HarnessState> = {},
  getEditSignal?: () => AbortSignal,
): Harness {
  const state: HarnessState = {
    clientId: "editor-test",
    markdown: "# Title\n\noriginal paragraph\n",
    filePath: "/Users/someone/Notes/draft.md",
    documentGeneration: 2,
    contentRevision: 7,
    selection: { from: 9, to: 17, text: "original" },
    ...initial,
  };
  const applySelectionReplacement = vi.fn(() => ({
    status: "applied",
    from: state.selection.from,
    to: state.selection.to,
  }));
  const flushPendingEdits = vi.fn(() => true);
  const notifyUser = vi.fn();
  const ports = {
    flushPendingEdits,
    getSelectionSnapshot: () => ({
      clientId: state.clientId,
      documentGeneration: state.documentGeneration,
      contentRevision: state.contentRevision,
      from: state.selection.from,
      to: state.selection.to,
      text: state.selection.text,
      head: state.selection.to,
      anchor: state.selection.from,
      ...(state.selection.editAccessToken !== undefined
        ? { editAccessToken: state.selection.editAccessToken }
        : {}),
    }),
    applySelectionReplacement: (request: SelectionReplacementRequest) =>
      applySelectionReplacement(request),
  } as unknown as CodeMirrorEditorPorts;

  const snapshot = (): DocumentSnapshot =>
    ({
      markdown: state.markdown,
      savedMarkdown: state.markdown,
      filePath: state.filePath,
      mode: "wysiwyg",
      isDirty: false,
      documentGeneration: state.documentGeneration,
      replaceIntent: "different",
      stateRevision: 1,
      contentRevision: state.contentRevision,
      persistenceStatus: { kind: "verified", checkpointId: null, sequence: null },
    }) as DocumentSnapshot;

  const dialogs = createMcpDialogBroker();
  const authorizations = createSelectionAuthorizations();
  let issued = 0;
  const host = createDesktopInkpointMcpHost({
    getSnapshot: snapshot,
    getEditSignal,
    getEditorPorts: () => ({ status: "available", ports }),
    dialogs,
    authorizations,
    decisionTimeoutMs: DECISION_TIMEOUT_MS,
    now: () => 1_000,
    newId: () => `auth-${++issued}`,
    notifyUser,
  });

  return {
    host,
    dialogs,
    authorizations,
    applySelectionReplacement,
    flushPendingEdits,
    notifyUser,
    setDocument: (patch) => {
      Object.assign(state, patch);
    },
    setReplacementResult: (result) => {
      applySelectionReplacement.mockReturnValue(result as never);
    },
  };
}

/** 让「超时后迟到接受」等 fire-and-forget 分支跑完。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function authorize(harness: Harness): Promise<string> {
  const reading = harness.host.readAuthorizedSelection();
  await flush();
  harness.dialogs.decide("allowed");
  const outcome = await reading;
  if (outcome.status !== "authorized") {
    throw new Error(`expected an authorized read, got ${outcome.status}`);
  }
  return outcome.authorizationId;
}

describe("read_active_selection", () => {
  it("空选区时不弹审批、不返回任何文本", async () => {
    const harness = createHarness({ selection: { from: 5, to: 5, text: "" } });
    const outcome = await harness.host.readAuthorizedSelection();
    expect(outcome.status).toBe("no-selection");
    expect(harness.dialogs.getSnapshot().request).toBeNull();
    expect(harness.authorizations.size()).toBe(0);
  });

  it("用户拒绝时返回 declined 且不建立授权", async () => {
    const harness = createHarness();
    const reading = harness.host.readAuthorizedSelection();
    expect(harness.dialogs.getSnapshot().request).toMatchObject({
      kind: "selection-access",
      request: { selectionLength: 8, documentTitle: "draft.md" },
    });
    await flush();
    harness.dialogs.decide("denied");
    const outcome = await reading;
    expect(outcome.status).toBe("authorization-declined");
    expect(harness.authorizations.size()).toBe(0);
    expect(harness.dialogs.getSnapshot().request).toBeNull();
  });

  it("用户允许后返回选区文本与文档/版本上下文，且不泄露文件路径", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    expect(authorizationId).toBe("auth-1");

    const reading = harness.host.readAuthorizedSelection();
    await flush();
    harness.dialogs.decide("allowed");
    const outcome = await reading;
    if (outcome.status !== "authorized") throw new Error("expected authorized");
    expect(outcome.context.selection.text).toBe("original");
    expect(outcome.context.documentTitle).toBe("draft.md");
    expect(outcome.context.documentGeneration).toBe(2);
    expect(outcome.context.contentRevision).toBe(7);
    expect(outcome.context.documentId).toMatch(/^doc:[0-9a-f-]{36}$/u);
    expect(JSON.stringify(outcome.context)).not.toContain("/Users/someone");
  });

  it("同一篇文档保持同一个 documentId，换文档才换身份", async () => {
    const harness = createHarness();
    const readOnce = async () => {
      const reading = harness.host.readAuthorizedSelection();
      await flush();
      harness.dialogs.decide("allowed");
      const outcome = await reading;
      if (outcome.status !== "authorized") throw new Error("expected authorized");
      return outcome.context.documentId;
    };

    const first = await readOnce();
    const second = await readOnce();
    expect(second).toBe(first);

    // 同一路径被重新载入仍是同一篇文档；路径变了才是另一篇。
    harness.setDocument({ documentGeneration: 3, contentRevision: 9 });
    expect(await readOnce()).toBe(first);

    harness.setDocument({
      filePath: "/Users/someone/Notes/other.md",
      documentGeneration: 4,
      contentRevision: 10,
    });
    expect(await readOnce()).not.toBe(first);
  });

  it("审批期间文档被改动时不给授权（要求重新读取）", async () => {
    const harness = createHarness();
    const reading = harness.host.readAuthorizedSelection();
    await flush();
    harness.setDocument({ contentRevision: 8 });
    harness.dialogs.decide("allowed");
    const outcome = await reading;
    expect(outcome.status).toBe("stale");
    expect(harness.authorizations.size()).toBe(0);
  });

  it("无人回应时返回 authorization-timeout 并关闭对话框", async () => {
    const harness = createHarness();
    const outcome = await harness.host.readAuthorizedSelection();
    expect(outcome.status).toBe("authorization-timeout");
    expect(harness.dialogs.getSnapshot().request).toBeNull();
  });

  it("审批被 Inkpoint 撤销时返回 voided，不把作废说成用户没批准", async () => {
    const harness = createHarness();
    const reading = harness.host.readAuthorizedSelection();
    await flush();

    harness.dialogs.dismissAll();
    const outcome = await reading;
    expect(outcome.status).toBe("voided");
    expect(outcome.status === "voided" ? outcome.message : "").toContain("closed the approval");
    expect(harness.authorizations.size()).toBe(0);
  });

  it("已有审批在进行时第二个读取得到 busy", async () => {
    const harness = createHarness();
    const first = harness.host.readAuthorizedSelection();
    await flush();
    const second = await harness.host.readAuthorizedSelection();
    expect(second.status).toBe("busy");
    harness.dialogs.decide("denied");
    await first;
  });
});

describe("submit_selection_replacement", () => {
  it("rejects an approved preview across a lock cycle and accepts a newly authorized request", async () => {
    let editAccess = new AbortController();
    const harness = createHarness({}, () => editAccess.signal);
    const authorizationId = await authorize(harness);
    const old = harness.host.submitReplacement({ authorizationId, replacement: "stale" });
    editAccess.abort();
    editAccess = new AbortController();
    harness.dialogs.decide("accepted");
    expect((await old).status).toBe("stale");
    expect(harness.applySelectionReplacement).not.toHaveBeenCalled();

    const fresh = harness.host.submitReplacement({
      authorizationId: await authorize(harness),
      replacement: "fresh",
    });
    harness.dialogs.decide("accepted");
    expect((await fresh).status).toBe("accepted");
    expect(harness.applySelectionReplacement).toHaveBeenCalledTimes(1);
  });

  it("未知授权 id 被拒绝", async () => {
    const harness = createHarness();
    const outcome = await harness.host.submitReplacement({
      authorizationId: "auth-does-not-exist",
      replacement: "rewritten",
    });
    expect(outcome.status).toBe("authorization-invalid");
    expect(harness.dialogs.getSnapshot().request).toBeNull();
  });

  it("授权后文档又变了（打字竞争）就拒绝，不弹评审", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    harness.setDocument({ contentRevision: 8 });
    const outcome = await harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    expect(outcome.status).toBe("authorization-invalid");
    expect(harness.dialogs.getSnapshot().request).toBeNull();
  });

  it("授权后选区变了也拒绝", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    harness.setDocument({ selection: { from: 9, to: 18, text: "original " } });
    const outcome = await harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    expect(outcome.status).toBe("authorization-invalid");
  });

  it("提议与原文相同则不弹评审", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    const outcome = await harness.host.submitReplacement({
      authorizationId,
      replacement: "original",
    });
    expect(outcome.status).toBe("no-changes");
    expect(harness.dialogs.getSnapshot().request).toBeNull();
  });

  it("空提议不烧掉一次性授权：之后的真提议仍能评审", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);

    const noop = await harness.host.submitReplacement({
      authorizationId,
      replacement: "original",
    });
    expect(noop.status).toBe("no-changes");
    // 没有任何可评审的内容，用户的那次授权必须还在。
    expect(harness.authorizations.size()).toBe(1);

    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    expect(harness.dialogs.getSnapshot().request).toMatchObject({
      kind: "replacement-review",
      request: { original: "original", replacement: "rewritten" },
    });
    // 真正打开评审的这一刻才消费。
    expect(harness.authorizations.size()).toBe(0);

    harness.dialogs.decide("discarded");
    expect((await submitting).status).toBe("rejected");
  });

  it("空提议也要先过依据复核：文档已变时报失效而不是 no-changes", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    harness.setDocument({ contentRevision: 8 });

    const outcome = await harness.host.submitReplacement({
      authorizationId,
      replacement: "original",
    });

    expect(outcome.status).toBe("authorization-invalid");
    expect(harness.dialogs.getSnapshot().request).toBeNull();
  });

  it("提议只打开评审：用户接受之前文档一个字符都不改", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();

    const review = harness.dialogs.getSnapshot().request;
    expect(review).toMatchObject({
      kind: "replacement-review",
      request: { documentTitle: "draft.md", original: "original", replacement: "rewritten" },
    });
    expect(harness.applySelectionReplacement).not.toHaveBeenCalled();

    const outcome = await submitting;
    expect(outcome.status).toBe("pending-review");
    expect(harness.applySelectionReplacement).not.toHaveBeenCalled();
  });

  it("接受后单次落地，并把完整依据交给编辑器端口", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("accepted");
    const outcome = await submitting;

    expect(outcome.status).toBe("accepted");
    expect(harness.applySelectionReplacement).toHaveBeenCalledTimes(1);
    expect(harness.applySelectionReplacement).toHaveBeenCalledWith({
      clientId: "editor-test",
      documentGeneration: 2,
      contentRevision: 7,
      from: 9,
      to: 17,
      originalText: "original",
      replacement: "rewritten",
    });
  });

  it("拒绝另一个编辑器实例上的同版本选区授权", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    harness.setDocument({ clientId: "replacement-editor" });
    const outcome = await harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    expect(outcome.status).toBe("authorization-invalid");
    expect(harness.applySelectionReplacement).not.toHaveBeenCalled();
  });

  it("放弃评审不改文档", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("discarded");
    const outcome = await submitting;
    expect(outcome.status).toBe("rejected");
    expect(harness.applySelectionReplacement).not.toHaveBeenCalled();
  });

  it("编辑器判定过期时不落地（第二层复核）", async () => {
    const harness = createHarness();
    harness.setReplacementResult({ status: "stale", reason: "original-text" });
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("accepted");
    const outcome = await submitting;
    expect(outcome.status).toBe("stale");
    expect(harness.applySelectionReplacement).toHaveBeenCalledTimes(1);
  });

  it("编辑器处于 IME 组合态时返回 composing", async () => {
    const harness = createHarness();
    harness.setReplacementResult({ status: "composing" });
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("accepted");
    const outcome = await submitting;
    expect(outcome.status).toBe("composing");
  });

  it("编辑器判定 rejected（提交撞上其它变更）时映射为 stale，不报编辑器不可用", async () => {
    const harness = createHarness();
    // `rejected` 与 MCP 语义里的 "rejected"（用户点了放弃）不是一回事：
    // 它的含义是「提交时另一处文档变更正在进行 / 状态已变」，客户端应当重新读选区。
    harness.setReplacementResult({ status: "rejected" });
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("accepted");
    const outcome = await submitting;

    expect(outcome.status).toBe("stale");
    expect(outcome.status === "stale" ? outcome.message : "").toContain("read_active_selection");
    expect(harness.applySelectionReplacement).toHaveBeenCalledTimes(1);
    // 用户点了「接受」却没落地：必须回到用户眼前，而不是静默。
    expect(harness.notifyUser).toHaveBeenCalledWith({
      kind: "replacement-not-applied",
      reason: "stale",
    });
  });

  it("客户端等超时后用户才接受：仍然落地（对话框不是假按钮）", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    const outcome = await harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    expect(outcome.status).toBe("pending-review");
    expect(harness.applySelectionReplacement).not.toHaveBeenCalled();

    harness.dialogs.decide("accepted");
    await flush();
    expect(harness.applySelectionReplacement).toHaveBeenCalledTimes(1);
    expect(harness.dialogs.getSnapshot().request).toBeNull();
    // 成功落地不需要额外提示：文档本身已经给出了结果。
    expect(harness.notifyUser).not.toHaveBeenCalled();
  });

  it("评审被 Inkpoint 撤销时返回 voided，而不是声称评审还开着", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();

    // 换文档 / 关桥 / 窗口销毁：对话框已被关掉，用户不再可能接受。
    harness.dialogs.dismissAll();
    const outcome = await submitting;
    expect(outcome.status).toBe("voided");
    expect(outcome.status === "voided" ? outcome.message : "").toContain("closed the review");
    expect(harness.applySelectionReplacement).not.toHaveBeenCalled();
  });

  it("接受没落地时给用户一条应用内提示（即使客户端早已超时）", async () => {
    const harness = createHarness();
    harness.setReplacementResult({ status: "stale", reason: "original-text" });
    const authorizationId = await authorize(harness);
    // 客户端先等到超时：它不会再收到结局，但用户仍然点了「接受」。
    const outcome = await harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    expect(outcome.status).toBe("pending-review");

    harness.dialogs.decide("accepted");
    await flush();
    expect(harness.notifyUser).toHaveBeenCalledWith({
      kind: "replacement-not-applied",
      reason: "stale",
    });
  });

  it("IME 组合态拒绝落地时也提示用户", async () => {
    const harness = createHarness();
    harness.setReplacementResult({ status: "composing" });
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("accepted");
    expect((await submitting).status).toBe("composing");
    expect(harness.notifyUser).toHaveBeenCalledWith({
      kind: "replacement-not-applied",
      reason: "composing",
    });
  });

  it("评审占线时返回 busy，但那次一次性授权仍然可用", async () => {
    const harness = createHarness();
    const firstId = await authorize(harness);
    const secondId = await authorize(harness);
    expect(harness.authorizations.size()).toBe(2);

    const reviewing = harness.host.submitReplacement({
      authorizationId: firstId,
      replacement: "first rewrite",
    });
    await flush();
    // 提交入口会消费 firstId，评审窗口现在开着。
    expect(harness.authorizations.size()).toBe(1);

    const busy = await harness.host.submitReplacement({
      authorizationId: secondId,
      replacement: "second rewrite",
    });
    expect(busy.status).toBe("busy");
    // 一次 `busy` 不能烧掉用户的授权：关掉另一个评审之后，同一个 id 还能用。
    expect(harness.authorizations.size()).toBe(1);
    expect(harness.dialogs.getSnapshot().request?.kind).toBe("replacement-review");

    harness.dialogs.decide("discarded");
    expect((await reviewing).status).toBe("rejected");

    const retried = harness.host.submitReplacement({
      authorizationId: secondId,
      replacement: "second rewrite",
    });
    await flush();
    expect(harness.authorizations.size()).toBe(0);
    harness.dialogs.decide("discarded");
    expect((await retried).status).toBe("rejected");
  });

  it("授权一次性：同一 authorizationId 不能提交两次", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    const first = await harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    expect(first.status).toBe("pending-review");
    harness.dialogs.decide("discarded");
    await flush();

    const second = await harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten again",
    });
    expect(second.status).toBe("authorization-invalid");
  });

  it("读取与提交前都会先刷新 WYSIWYG 里未提交的投影编辑", async () => {
    const harness = createHarness();
    const authorizationId = await authorize(harness);
    // 读取入口 + 审批通过后的复核各刷新一次（表格单元格等投影编辑必须先落进文档，
    // 否则读到的是落后一步的选区/文本）。
    expect(harness.flushPendingEdits).toHaveBeenCalledTimes(2);

    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("accepted");
    await submitting;
    // 再加上提交入口与接受落地各一次。
    expect(harness.flushPendingEdits).toHaveBeenCalledTimes(4);
  });

  it("启用编辑锁时透传 selection 快照上的 editAccessToken，令牌变化时拒绝旧授权", async () => {
    const controller = new AbortController();
    const harness = createHarness(
      { selection: { from: 9, to: 17, text: "original", editAccessToken: "edit-access-1" } },
      () => controller.signal,
    );
    const authorizationId = await authorize(harness);
    const submitting = harness.host.submitReplacement({
      authorizationId,
      replacement: "rewritten",
    });
    await flush();
    harness.dialogs.decide("accepted");
    const outcome = await submitting;

    expect(outcome.status).toBe("accepted");
    expect(harness.applySelectionReplacement).toHaveBeenCalledWith({
      clientId: "editor-test",
      documentGeneration: 2,
      contentRevision: 7,
      from: 9,
      to: 17,
      originalText: "original",
      replacement: "rewritten",
      editAccessToken: "edit-access-1",
    });
  });
});
