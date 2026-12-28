// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import {
  createCodeMirrorEditorBridge,
  type CodeMirrorEditorExternalEditSettlement,
  type CodeMirrorEditorPorts,
} from "@md-editor/editor";
import { normalizePath, type FileService } from "@md-editor/file-system";
import { afterEach, describe, expect, it } from "vitest";
import { applyLinkUpdatePlan } from "../../../src/app/references/link-update-apply";
import { createLinkUpdateJournal } from "../../../src/app/references/link-update-journal";
import {
  createDesktopLinkUpdatePorts,
  type LinkUpdateDocumentPorts,
} from "../../../src/app/references/link-update-native-port";
import type { LinkUpdateEdit, LinkUpdatePlan } from "../../../src/app/references/link-update-plan";
import { extractReferenceSource } from "../../../src/app/references/reference-extraction";
import { runtime } from "../../../src/app/runtime/editor-runtime";

/**
 * 打开文档写入的**排队结算**回归（真实 CodeMirror 桥 + 可控组合输入）。
 *
 * 复现的缺陷：IME 组合期里 `applyExternalEdit` 返回 `queued-composition`（写入稍后才落地），
 * 端口若当场归一为 `skipped`，链接修复会把这次 buffer 改动漏记：内容实际写进去了，
 * 但 journal 没有条目、索引也没有失效通知 —— 撤销缺一条、图谱仍旧事实。
 *
 * 契约：端口必须按同一 `operationId` 等待 `settled` 的真实终态；只有终态 `applied` / `noop`
 * 才是 `applied`，`stale` / `cancelled` / `reconcile-required` 一律 `skipped`。
 * 应用与撤销都只能凭终态记账，取消 / 被替代 / 过期 / 换文 / 销毁都不得产生错误写入或假成功。
 */

const OPEN_PATH = "/synthetic/doc.md";
const CLOSED_PATH = "/synthetic/closed.md";
const BEFORE = "[link](before.md)\n";
const AFTER = "[link](after.md)\n";
const CLOSED_BEFORE = "见 [link](before.md)\n";
const CLOSED_AFTER = "见 [link](after.md)\n";
const TYPED = "[用户输入](typed.md)\n";
const REPLACED = "[另一篇](replaced.md)\n";

afterEach(() => {
  runtime.document.replaceDocument(
    { markdown: "", savedMarkdown: "", filePath: null },
    { kind: "command", commandId: "test.reset" },
  );
});

interface Mounted {
  readonly parent: HTMLElement;
  readonly bridge: ReturnType<typeof createCodeMirrorEditorBridge>;
  readonly view: EditorView;
}

function mountEditor(
  markdown: string,
  onQueuedExternalEditResult: (result: CodeMirrorEditorExternalEditSettlement) => void = () => {},
): Mounted {
  runtime.document.replaceDocument(
    { markdown, savedMarkdown: markdown, filePath: OPEN_PATH },
    { kind: "command", commandId: "test.open" },
  );
  const parent = document.body.appendChild(document.createElement("div"));
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document: runtime.document,
    onSyncError: () => undefined,
    onQueuedExternalEditResult,
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  return { parent, bridge, view };
}

function destroyEditor(mounted: Mounted): void {
  mounted.bridge.destroy();
  mounted.parent.remove();
}

/** 真实桌面端口 + 索引通知探针（`markDocumentsChanged` 由连接层注入）。 */
function createPorts(mounted: Mounted, changed: string[][] = []): LinkUpdateDocumentPorts {
  const base = createDesktopLinkUpdatePorts({
    fileService: {} as FileService,
    getWorkspaceRoot: () => "/synthetic",
    getRendererPorts: () => ({ status: "available", ports: mounted.bridge.ports }),
  });
  return {
    ...base,
    markDocumentsChanged: (paths) => changed.push([...paths]),
  };
}

/**
 * 给真实端口接上一份内存磁盘（读取 + 带版本复验的批量写），
 * 用来验证「磁盘批次成功 + buffer 排队结算」这一批次的记账。
 */
function withDisk(
  ports: LinkUpdateDocumentPorts,
  files: Map<string, string>,
): LinkUpdateDocumentPorts {
  return {
    ...ports,
    readClosedDocument: async (path) => {
      const markdown = files.get(normalizePath(path));
      if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
      return { markdown, version: `v:${markdown}` };
    },
    writeClosedDocuments: async (edits) => {
      const applied: { path: string; version: string }[] = [];
      const previous: [string, string][] = [];
      for (const edit of edits) {
        const path = normalizePath(edit.path);
        const before = files.get(path);
        if (before === undefined) {
          for (const [restoredPath, markdown] of previous) files.set(restoredPath, markdown);
          return {
            applied: [],
            failure: { path, phase: "read", code: "read-failed:not-found" },
            rollback: { restored: previous.map(([restored]) => restored), failed: [] },
          };
        }
        if (edit.expectedVersion !== undefined && edit.expectedVersion !== `v:${before}`) {
          for (const [restoredPath, markdown] of previous) files.set(restoredPath, markdown);
          return {
            applied: [],
            failure: { path, phase: "conflict", code: "target-changed" },
            rollback: { restored: previous.map(([restored]) => restored), failed: [] },
          };
        }
        previous.push([path, before]);
        files.set(path, edit.markdown);
        applied.push({ path, version: `v:${edit.markdown}` });
      }
      return { applied, failure: null, rollback: null };
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function startComposition(view: EditorView): void {
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
}

function endComposition(view: EditorView): void {
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
}

/** 组合期用户在编辑器里上屏（真实视图事务 → 渲染器来源 → 核心版本前进）。 */
function typeInEditor(mounted: Mounted, markdown: string): void {
  mounted.view.dispatch({
    changes: { from: 0, to: mounted.view.state.doc.length, insert: markdown },
    userEvent: "input.type",
  });
}

/** 用真实抽取器构造一条「打开文档」的计划项（身份与 apply 的重新匹配同一来源）。 */
function buildOpenPlan(): LinkUpdatePlan {
  const extraction = extractReferenceSource(BEFORE);
  const index = extraction.references.findIndex((reference) => reference.rawTarget === "before.md");
  const reference = extraction.references[index]!;
  const edit: LinkUpdateEdit = {
    sourcePath: normalizePath(OPEN_PATH),
    kind: reference.kind,
    targetRange: reference.targetRange,
    rawTarget: "before.md",
    newRawTarget: "after.md",
    line: extraction.lines[index] ?? null,
    occurrence: extraction.occurrences[index]!,
    oldAbsolute: "/synthetic/before.md",
    newAbsolute: "/synthetic/after.md",
  };
  return {
    mapping: { kind: "file", from: "/synthetic/before.md", to: "/synthetic/after.md" },
    edits: [edit],
    documentCount: 1,
  };
}

/** 磁盘 + 打开文档各一条计划项（同一批次里一半走磁盘、一半走 buffer）。 */
function buildMixedPlan(): LinkUpdatePlan {
  const extraction = extractReferenceSource(CLOSED_BEFORE);
  const index = extraction.references.findIndex((reference) => reference.rawTarget === "before.md");
  const reference = extraction.references[index]!;
  const closedEdit: LinkUpdateEdit = {
    sourcePath: normalizePath(CLOSED_PATH),
    kind: reference.kind,
    targetRange: reference.targetRange,
    rawTarget: "before.md",
    newRawTarget: "after.md",
    line: extraction.lines[index] ?? null,
    occurrence: extraction.occurrences[index]!,
    oldAbsolute: "/synthetic/before.md",
    newAbsolute: "/synthetic/after.md",
  };
  const openPlan = buildOpenPlan();
  return {
    ...openPlan,
    edits: [closedEdit, ...openPlan.edits],
    documentCount: 2,
  };
}

describe("打开文档写入：按 operationId 等待真实终态", () => {
  it("排队后组合结束才 applied，内容落地", async () => {
    const mounted = mountEditor(BEFORE);
    try {
      const ports = createPorts(mounted);
      startComposition(mounted.view);
      expect(mounted.bridge.ports.isComposing()).toBe(true);
      let settled = false;
      const result = ports.applyOpenDocument(AFTER).then((status) => {
        settled = true;
        return status;
      });
      await flushMicrotasks();
      expect(settled).toBe(false);
      endComposition(mounted.view);
      await expect(result).resolves.toBe("applied");
      expect(runtime.document.getSnapshot().markdown).toBe(AFTER);
    } finally {
      destroyEditor(mounted);
    }
  });

  it("内容与当前一致 → noop 归一为 applied", async () => {
    const mounted = mountEditor(AFTER);
    try {
      const ports = createPorts(mounted);
      await expect(ports.applyOpenDocument(AFTER)).resolves.toBe("applied");
    } finally {
      destroyEditor(mounted);
    }
  });

  it("终态 operationId 不匹配 → skipped，不把别人的成功当自己的", async () => {
    const fakePorts = {
      applyExternalEdit: () => ({
        status: "queued-composition" as const,
        operationId: "someone-else",
        settled: Promise.resolve({
          status: "applied" as const,
          operationId: "someone-else",
          receipt: {} as never,
        }),
      }),
    } as unknown as CodeMirrorEditorPorts;
    const ports = createDesktopLinkUpdatePorts({
      fileService: {} as FileService,
      getWorkspaceRoot: () => "/synthetic",
      getRendererPorts: () => ({ status: "available", ports: fakePorts }),
    });

    await expect(ports.applyOpenDocument(AFTER)).resolves.toBe("skipped");
  });
});

describe("应用：排队结算后的记账与通知", () => {
  it("组合结束才记录 journal 与索引，且各一次", async () => {
    const mounted = mountEditor(BEFORE);
    try {
      const changed: string[][] = [];
      const ports = createPorts(mounted, changed);
      const journal = createLinkUpdateJournal();
      startComposition(mounted.view);
      const outcome = applyLinkUpdatePlan({ plan: buildOpenPlan(), ports, journal });
      await flushMicrotasks();
      // 排队不是完成：结算前不得提交 buffer 条目，也不得通知索引。
      expect(journal.size()).toBe(0);
      expect(changed).toEqual([]);
      endComposition(mounted.view);

      const result = await outcome;
      expect(result.stats).toMatchObject({ fixed: 1, stale: 0, bufferSkipped: 0 });
      expect(runtime.document.getSnapshot().markdown).toBe(AFTER);
      expect(journal.peek()).toHaveLength(1);
      expect(journal.peek()?.[0]).toMatchObject({
        path: normalizePath(OPEN_PATH),
        wasOpen: true,
        before: BEFORE,
        after: AFTER,
      });
      expect(changed).toEqual([[normalizePath(OPEN_PATH)]]);
    } finally {
      destroyEditor(mounted);
    }
  });

  it("组合期内容变化 → 终态过期：不写 buffer、不记录、不通知", async () => {
    const mounted = mountEditor(BEFORE);
    try {
      const changed: string[][] = [];
      const ports = createPorts(mounted, changed);
      const journal = createLinkUpdateJournal();
      startComposition(mounted.view);
      const outcome = applyLinkUpdatePlan({ plan: buildOpenPlan(), ports, journal });
      await flushMicrotasks();
      // 组合期用户接着上屏：预期版本已过期，重新提交时必须被拒绝。
      typeInEditor(mounted, TYPED);
      endComposition(mounted.view);

      const result = await outcome;
      expect(result.stats).toMatchObject({ fixed: 0, stale: 1, bufferSkipped: 1 });
      expect(runtime.document.getSnapshot().markdown).toBe(TYPED);
      expect(journal.size()).toBe(0);
      expect(changed).toEqual([]);
    } finally {
      destroyEditor(mounted);
    }
  });

  it("排队期间换文 → 取消为 skipped，不写进新文档", async () => {
    const mounted = mountEditor(BEFORE);
    try {
      const changed: string[][] = [];
      const ports = createPorts(mounted, changed);
      const journal = createLinkUpdateJournal();
      startComposition(mounted.view);
      const outcome = applyLinkUpdatePlan({ plan: buildOpenPlan(), ports, journal });
      await flushMicrotasks();
      runtime.document.replaceDocument(
        { markdown: REPLACED, savedMarkdown: REPLACED, filePath: OPEN_PATH },
        { kind: "command", commandId: "test.replace" },
      );
      endComposition(mounted.view);

      const result = await outcome;
      expect(result.stats).toMatchObject({ fixed: 0, stale: 1, bufferSkipped: 1 });
      expect(runtime.document.getSnapshot().markdown).toBe(REPLACED);
      expect(journal.size()).toBe(0);
      expect(changed).toEqual([]);
    } finally {
      destroyEditor(mounted);
    }
  });

  it("排队期间销毁渲染器 → skipped 且不悬挂", async () => {
    const mounted = mountEditor(BEFORE);
    const ports = createPorts(mounted);
    startComposition(mounted.view);
    const result = ports.applyOpenDocument(AFTER);
    await flushMicrotasks();
    destroyEditor(mounted);

    await expect(result).resolves.toBe("skipped");
    expect(runtime.document.getSnapshot().markdown).toBe(BEFORE);
  });

  it("排队中被替代 → 只结算为 skipped，后一次编辑生效", async () => {
    const mounted = mountEditor(BEFORE);
    try {
      const ports = createPorts(mounted);
      startComposition(mounted.view);
      const ours = ports.applyOpenDocument(AFTER);
      await flushMicrotasks();
      const snapshot = runtime.document.getSnapshot();
      const superseding = mounted.bridge.ports.applyExternalEdit({
        operationId: "test:superseding",
        markdown: "[later](later.md)\n",
        expectedGeneration: snapshot.documentGeneration,
        expectedContentRevision: snapshot.contentRevision,
        selection: "preserve-offset-clamped",
      });
      expect(superseding.status).toBe("queued-composition");
      endComposition(mounted.view);

      await expect(ours).resolves.toBe("skipped");
      await flushMicrotasks();
      expect(runtime.document.getSnapshot().markdown).toBe("[later](later.md)\n");
    } finally {
      destroyEditor(mounted);
    }
  });

  it("批次部分成功：磁盘先落地并记账，buffer 排队结算后追加同一笔", async () => {
    const mounted = mountEditor(BEFORE);
    try {
      const changed: string[][] = [];
      const files = new Map([[CLOSED_PATH, CLOSED_BEFORE]]);
      const ports = withDisk(createPorts(mounted, changed), files);
      const journal = createLinkUpdateJournal();
      startComposition(mounted.view);
      const outcome = applyLinkUpdatePlan({ plan: buildMixedPlan(), ports, journal });
      await flushMicrotasks();

      // 磁盘条目已提交，buffer 仍在排队：不能提前把打开文档算进这一笔，也不能提前通知索引。
      expect(files.get(CLOSED_PATH)).toBe(CLOSED_AFTER);
      expect(journal.size()).toBe(1);
      expect(journal.peek()?.map((entry) => entry.path)).toEqual([normalizePath(CLOSED_PATH)]);
      expect(changed).toEqual([]);

      endComposition(mounted.view);
      const result = await outcome;
      expect(result.stats).toMatchObject({ fixed: 2, stale: 0, bufferSkipped: 0 });
      expect(runtime.document.getSnapshot().markdown).toBe(AFTER);
      // 结算后 buffer 条目并入同一笔 journal，索引只收到一次批量通知（磁盘在前、buffer 在后）。
      expect(journal.size()).toBe(1);
      expect(journal.peek()?.map((entry) => entry.path)).toEqual([
        normalizePath(CLOSED_PATH),
        normalizePath(OPEN_PATH),
      ]);
      expect(changed).toEqual([[normalizePath(CLOSED_PATH), normalizePath(OPEN_PATH)]]);
    } finally {
      destroyEditor(mounted);
    }
  });

  it("批次部分成功：buffer 终态过期时磁盘保留、只记磁盘条目", async () => {
    const mounted = mountEditor(BEFORE);
    try {
      const changed: string[][] = [];
      const files = new Map([[CLOSED_PATH, CLOSED_BEFORE]]);
      const ports = withDisk(createPorts(mounted, changed), files);
      const journal = createLinkUpdateJournal();
      startComposition(mounted.view);
      const outcome = applyLinkUpdatePlan({ plan: buildMixedPlan(), ports, journal });
      await flushMicrotasks();
      typeInEditor(mounted, TYPED);
      endComposition(mounted.view);

      const result = await outcome;
      expect(result.stats).toMatchObject({ fixed: 1, stale: 1, bufferSkipped: 1 });
      expect(files.get(CLOSED_PATH)).toBe(CLOSED_AFTER);
      expect(runtime.document.getSnapshot().markdown).toBe(TYPED);
      expect(journal.peek()?.map((entry) => entry.path)).toEqual([normalizePath(CLOSED_PATH)]);

      // 撤销只恢复真正写过的磁盘条目，过期 buffer 不在这一笔里。
      const undone = await journal.undoLast(ports);
      expect(undone).toMatchObject({ restored: [normalizePath(CLOSED_PATH)], failed: [] });
      expect(files.get(CLOSED_PATH)).toBe(CLOSED_BEFORE);
      expect(runtime.document.getSnapshot().markdown).toBe(TYPED);
    } finally {
      destroyEditor(mounted);
    }
  });
});

describe("撤销：排队结算后的恢复与冲突", () => {
  function commitOpenEntry(journal: ReturnType<typeof createLinkUpdateJournal>): void {
    journal.commit([
      { path: normalizePath(OPEN_PATH), before: BEFORE, after: AFTER, wasOpen: true },
    ]);
  }

  it("组合结束才恢复 before，索引只通知一次，重新撤销无操作", async () => {
    const mounted = mountEditor(AFTER);
    try {
      const changed: string[][] = [];
      const ports = createPorts(mounted, changed);
      const journal = createLinkUpdateJournal();
      commitOpenEntry(journal);
      startComposition(mounted.view);
      let settled = false;
      const undo = journal.undoLast(ports).then((result) => {
        settled = true;
        return result;
      });
      await flushMicrotasks();
      expect(settled).toBe(false);
      expect(changed).toEqual([]);
      endComposition(mounted.view);

      const result = await undo;
      expect(result).toMatchObject({
        entries: 1,
        restored: [normalizePath(OPEN_PATH)],
        conflicts: [],
        failed: [],
      });
      expect(runtime.document.getSnapshot().markdown).toBe(BEFORE);
      expect(changed).toEqual([[normalizePath(OPEN_PATH)]]);
      // 重新撤销：这笔 journal 已经消费过，不能再次写入。
      await expect(journal.undoLast(ports)).resolves.toBeNull();
      expect(runtime.document.getSnapshot().markdown).toBe(BEFORE);
    } finally {
      destroyEditor(mounted);
    }
  });

  it("撤销排队期间换文 → 冲突，不写入也不通知", async () => {
    const mounted = mountEditor(AFTER);
    try {
      const changed: string[][] = [];
      const ports = createPorts(mounted, changed);
      const journal = createLinkUpdateJournal();
      commitOpenEntry(journal);
      startComposition(mounted.view);
      const undo = journal.undoLast(ports);
      await flushMicrotasks();
      runtime.document.replaceDocument(
        { markdown: REPLACED, savedMarkdown: REPLACED, filePath: OPEN_PATH },
        { kind: "command", commandId: "test.replace" },
      );
      endComposition(mounted.view);

      const result = await undo;
      expect(result).toMatchObject({
        restored: [],
        conflicts: [normalizePath(OPEN_PATH)],
        failed: [],
      });
      expect(runtime.document.getSnapshot().markdown).toBe(REPLACED);
      expect(changed).toEqual([]);
      expect(journal.size()).toBe(0);
    } finally {
      destroyEditor(mounted);
    }
  });

  it("撤销排队期间继续输入 → 冲突，不覆盖用户新内容", async () => {
    const mounted = mountEditor(AFTER);
    try {
      const changed: string[][] = [];
      const ports = createPorts(mounted, changed);
      const journal = createLinkUpdateJournal();
      commitOpenEntry(journal);
      startComposition(mounted.view);
      const undo = journal.undoLast(ports);
      await flushMicrotasks();
      typeInEditor(mounted, TYPED);
      endComposition(mounted.view);

      const result = await undo;
      expect(result).toMatchObject({ restored: [], conflicts: [normalizePath(OPEN_PATH)] });
      expect(runtime.document.getSnapshot().markdown).toBe(TYPED);
      expect(changed).toEqual([]);
    } finally {
      destroyEditor(mounted);
    }
  });
});

it.each(["end", "destroy"] as const)(
  "settles each widget IME operation exactly once on %s",
  async (boundary) => {
    const receipts: CodeMirrorEditorExternalEditSettlement[] = [];
    const mounted = mountEditor("| H |\n| --- |\n| cell |\n", (result) => receipts.push(result));
    try {
      const cell = mounted.parent.querySelector(".cm-md-table-widget__cell-editor")!;
      cell.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      const snapshot = runtime.document.getSnapshot();
      const requests = ["one", "two"].map((name) =>
        mounted.bridge.ports.applyExternalEdit({
          operationId: `fixture:${name}`,
          markdown: `# ${name}`,
          expectedGeneration: snapshot.documentGeneration,
          expectedContentRevision: snapshot.contentRevision,
        }),
      );
      expect(requests.map(({ status }) => status)).toEqual([
        "queued-composition",
        "queued-composition",
      ]);
      if (boundary === "destroy") mounted.bridge.destroy();
      else {
        cell.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        cell.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      }
      await flushMicrotasks();
      expect(receipts.map(({ operationId, status }) => [operationId, status])).toEqual([
        ["fixture:one", "cancelled"],
        ["fixture:two", boundary === "end" ? "applied" : "cancelled"],
      ]);
    } finally {
      destroyEditor(mounted);
    }
  },
);
