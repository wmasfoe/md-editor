/**
 * @file link-update-apply.test.ts
 * @description
 * A1–A16：链接修复的应用编排（读取 → 重新匹配 → 降序替换 → 先磁盘后 buffer → 一笔 journal）。
 *
 * 全部用内存端口：原生批量写用一个「同语义的最小实现」（版本校验 + 回滚），
 * 编辑器用 `applyOpenDocument` 的打桩状态；测试只断言编排顺序与计数，不重复验证原生能力。
 */
import { normalizePath } from "@md-editor/file-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AppliedWorkspaceTextEdit,
  WorkspaceTextEditFailure,
  WorkspaceTextEditPayload,
  WorkspaceTextEditResult,
} from "../../../src/types";
import {
  applyLinkUpdatePlan,
  type LinkUpdateApplyPorts,
} from "../../../src/app/references/link-update-apply";
import {
  createLinkUpdateJournal,
  type LinkUpdateJournal,
} from "../../../src/app/references/link-update-journal";
import {
  mergeLinkUpdatePlans,
  type LinkUpdateEdit,
  type LinkUpdatePlan,
} from "../../../src/app/references/link-update-plan";
import { linkUpdateEditKey } from "../../../src/app/references/link-update-edit-key";
import { extractReferenceSource } from "../../../src/app/references/reference-extraction";

const ROOT = "/ws";
const A_PATH = `${ROOT}/docs/a.md`;
const B_PATH = `${ROOT}/docs/b.md`;
const C_PATH = `${ROOT}/docs/c.md`;
/** 两个内容不同的同形文档（A5/A6 需要两篇不同正文）。 */
const GLYPH_FIRST = "见 [b](b.md)\n";
const GLYPH_SECOND = "也见 [b](b.md)\n";

/** 内容版本令牌：只要求同内容同令牌、不同内容不同令牌。 */
function versionOf(markdown: string): string {
  return `v:${markdown.length}:${markdown}`;
}

/** 未携带基线（`undefined`/`null`）视为不校验，否则必须字节级一致。 */
function matchesVersion(markdown: string, expected: string | null | undefined): boolean {
  return expected === null || expected === undefined || versionOf(markdown) === expected;
}

/**
 * 按「当前正文」构造一条计划项。
 *
 * 计划项的身份来自抽取器（kind + rawTarget + occurrence）：测试若自己拼偏移，
 * 就会绕过真正要验证的「重新定位」逻辑。
 */
function editFrom(
  markdown: string,
  sourcePath: string,
  rawTarget: string,
  newRawTarget: string,
  occurrenceIndex = 0,
): LinkUpdateEdit {
  const extraction = extractReferenceSource(markdown);
  const indices = extraction.references
    .map((reference, index) => ({ reference, index }))
    .filter((entry) => entry.reference.rawTarget === rawTarget);
  const entry = indices[occurrenceIndex];
  if (!entry) throw new Error(`fixture has no reference ${rawTarget}`);
  return {
    sourcePath: normalizePath(sourcePath),
    kind: entry.reference.kind,
    targetRange: entry.reference.targetRange,
    rawTarget,
    newRawTarget,
    line: extraction.lines[entry.index] ?? null,
    occurrence: extraction.occurrences[entry.index]!,
    oldAbsolute: "/old/absolute",
    newAbsolute: "/new/absolute",
  };
}

function planOf(...edits: LinkUpdateEdit[]): LinkUpdatePlan {
  return {
    mapping: { kind: "file", from: `${ROOT}/docs/b.md`, to: `${ROOT}/docs/c.md` },
    edits,
    documentCount: new Set(edits.map((edit) => edit.sourcePath)).size,
  };
}

interface HarnessOptions {
  readonly files: Readonly<Record<string, string>>;
  /** 当前打开的文档（只有一篇）。 */
  readonly open?: { readonly path: string; readonly markdown: string };
  /** 这些路径的写入阶段失败（模拟只读/权限）。 */
  readonly failWriteAt?: readonly string[];
  /** 写入中途失败时，回滚也失败（文件继续保持新内容）。 */
  readonly failRollback?: boolean;
  /** 打开文档写入返回的状态。 */
  readonly bufferStatus?: "applied" | "skipped";
  /** 打开文档写入抛错。 */
  readonly throwOnBuffer?: boolean;
  /** 读到之后、写入之前被外部改写（复现 TOCTOU 窗口）；一次性生效。 */
  readonly externalWriteAfterRead?: Readonly<Record<string, string>>;
  /** 每次读取磁盘文档后的回调（模拟 apply 期间用户切了文档/又敲了字）。 */
  readonly onRead?: (path: string) => void;
}

interface Harness {
  readonly ports: LinkUpdateApplyPorts;
  readonly journal: LinkUpdateJournal;
  readonly files: Map<string, string>;
  readonly writeBatches: WorkspaceTextEditPayload[][];
  readonly bufferWrites: string[];
  readonly changedBatches: string[][];
  /** 模拟 apply 期间用户切到另一篇文档。 */
  readonly setOpen: (path: string, markdown: string) => void;
}

/** 内存宿主：磁盘文件 + 一个打开文档 + 同语义的原生批量写。 */
function createHarness(options: HarnessOptions): Harness {
  const files = new Map(
    Object.entries(options.files).map(([path, markdown]) => [normalizePath(path), markdown]),
  );
  const writeBatches: WorkspaceTextEditPayload[][] = [];
  const bufferWrites: string[] = [];
  const changedBatches: string[][] = [];
  let open: { path: string; markdown: string } | null = options.open
    ? { path: normalizePath(options.open.path), markdown: options.open.markdown }
    : null;

  const rollback = (
    applied: readonly AppliedWorkspaceTextEdit[],
    previous: ReadonlyMap<string, string>,
    failure: WorkspaceTextEditFailure,
  ): WorkspaceTextEditResult => {
    const restored: string[] = [];
    const failed: string[] = [];
    for (const entry of applied) {
      if (options.failRollback) {
        failed.push(entry.path);
        continue;
      }
      files.set(entry.path, previous.get(entry.path) ?? "");
      restored.push(entry.path);
    }
    return {
      // 失败时 applied 只保留「回滚失败、仍持有新内容」的文件。
      applied: applied.filter((entry) => failed.includes(entry.path)),
      failure,
      rollback: { restored, failed },
    };
  };

  const pendingExternalWrites = new Map(
    Object.entries(options.externalWriteAfterRead ?? {}).map(([path, markdown]) => [
      normalizePath(path),
      markdown,
    ]),
  );

  const ports: LinkUpdateApplyPorts = {
    getOpenDocument: () => (open ? { ...open, generation: 7, contentRevision: 3 } : null),
    readClosedDocument: async (path) => {
      const normalized = normalizePath(path);
      const markdown = files.get(normalized);
      if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
      const read = { markdown, version: versionOf(markdown) };
      // 读取与写入之间的外部改写：版本令牌仍然指向读到的旧内容。
      options.onRead?.(normalized);
      const external = pendingExternalWrites.get(normalized);
      if (external !== undefined) {
        pendingExternalWrites.delete(normalized);
        files.set(normalized, external);
      }
      return read;
    },
    writeClosedDocuments: async (edits) => {
      writeBatches.push(edits.map((edit) => ({ ...edit })));
      const previous = new Map<string, string>();
      const applied: AppliedWorkspaceTextEdit[] = [];
      for (const edit of edits) {
        const before = files.get(edit.path);
        if (before === undefined) {
          return rollback(applied, previous, {
            path: edit.path,
            phase: "read",
            code: "read-failed:not-found",
          });
        }
        if (!matchesVersion(before, edit.expectedVersion)) {
          return rollback(applied, previous, {
            path: edit.path,
            phase: "conflict",
            code: "target-changed",
          });
        }
        if (options.failWriteAt?.includes(edit.path)) {
          return rollback(applied, previous, {
            path: edit.path,
            phase: "rename",
            code: "injected-write-failure",
          });
        }
        previous.set(edit.path, before);
        files.set(edit.path, edit.markdown);
        applied.push({ path: edit.path, version: versionOf(edit.markdown) });
      }
      return { applied, failure: null, rollback: null };
    },
    applyOpenDocument: async (markdown) => {
      if (options.throwOnBuffer) throw new Error("renderer exploded");
      bufferWrites.push(markdown);
      if (options.bufferStatus === "skipped") return "skipped";
      if (open) open.markdown = markdown;
      return "applied";
    },
    markDocumentsChanged: (paths) => {
      changedBatches.push([...paths]);
    },
  };

  return {
    ports,
    journal: createLinkUpdateJournal(),
    files,
    writeBatches,
    bufferWrites,
    changedBatches,
    setOpen: (path, markdown) => {
      open = { path: normalizePath(path), markdown };
    },
  };
}

beforeEach(() => {
  // 静默路径只留诊断日志：拦下来既断言「有日志」也不污染测试输出。
  vi.spyOn(console, "debug").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("apply：替换与匹配", () => {
  it("A1 按当前正文定位并降序替换，多 edit 的偏移不串位", async () => {
    const markdown = "见 [b](b.md) 与 [又一处](b.md)\n";
    const harness = createHarness({ files: { [A_PATH]: markdown } });
    // 两条 edit 的偏移来自同一份正文；逆序应用才不会被自己的长度变化带偏。
    const edits = [
      editFrom(markdown, A_PATH, "b.md", "c.md", 0),
      editFrom(markdown, A_PATH, "b.md", "../notes/c.md", 1),
    ];

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(...edits),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.files.get(A_PATH)).toBe("见 [b](c.md) 与 [又一处](../notes/c.md)\n");
    expect(outcome.stats).toMatchObject({ fixed: 2, dropped: 0, rolledBack: false });
    expect(harness.writeBatches).toHaveLength(1);
    // 版本令牌来自读取结果，写请求必须带上它。
    expect(harness.writeBatches[0]![0]!.expectedVersion).toBe(versionOf(markdown));
    expect(harness.changedBatches).toEqual([[A_PATH]]);
  });

  it("A2 用户已手动改掉地址 → 丢弃该项，其余照常应用", async () => {
    const planned = "见 [b](b.md) 与 [c](c.md)\n";
    const current = "见 [b](hand-edited.md) 与 [c](c.md)\n";
    const harness = createHarness({ files: { [A_PATH]: current } });
    const edits = [
      editFrom(planned, A_PATH, "b.md", "b-renamed.md", 0),
      editFrom(planned, A_PATH, "c.md", "c-renamed.md", 0),
    ];

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(...edits),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.files.get(A_PATH)).toBe("见 [b](hand-edited.md) 与 [c](c-renamed.md)\n");
    expect(outcome.stats).toMatchObject({ fixed: 1, dropped: 1 });
  });

  it("A3 同一段地址被多条编辑指向时只应用一次", async () => {
    const markdown = "[ref]: b.md\n\n见 [x][ref]\n";
    const harness = createHarness({ files: { [A_PATH]: markdown } });
    const definition = editFrom(markdown, A_PATH, "b.md", "c.md", 0);

    const outcome = await applyLinkUpdatePlan({
      // 引用式定义与其使用共享同一段地址：重复项不能写入两次。
      plan: planOf(definition, { ...definition }),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.files.get(A_PATH)).toBe("[ref]: c.md\n\n见 [x][ref]\n");
    expect(outcome.stats.fixed).toBe(1);
  });

  it("A17 同一段地址被两条身份不同的编辑指向时后项覆盖（不让旧计划胜出）", async () => {
    const markdown = "[ref]: b.md\n\n见 [x][ref]\n";
    const harness = createHarness({ files: { [A_PATH]: markdown } });
    // 合并后的计划按「先旧计划、后新计划」排序；两条编辑身份不同（定义 vs 使用）却指向同一段地址。
    // first-wins 会把旧目标写进文件并静默丢掉新计划。
    const stale = editFrom(markdown, A_PATH, "b.md", "old.md", 0);
    const fresh = editFrom(markdown, A_PATH, "b.md", "new.md", 1);

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(stale, fresh),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.files.get(A_PATH)).toBe("[ref]: new.md\n\n见 [x][ref]\n");
    expect(outcome.stats.fixed).toBe(1);
  });

  it("A10 CRLF 文档只替换地址字节，行尾保持不动", async () => {
    const markdown = "# A\r\n\r\n见 [b](b.md)\r\n";
    const harness = createHarness({ files: { [A_PATH]: markdown } });

    await applyLinkUpdatePlan({
      plan: planOf(editFrom(markdown, A_PATH, "b.md", "c.md")),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.files.get(A_PATH)).toBe("# A\r\n\r\n见 [b](c.md)\r\n");
  });
});

describe("apply：打开文档与磁盘的分工", () => {
  it("A4 未打开文档走批量端口，打开文档走 applyExternalEdit 端口", async () => {
    const openMarkdown = "见 [b](b.md)\n";
    const closedMarkdown = "见 [b](b.md)\n";
    const harness = createHarness({
      files: { [A_PATH]: openMarkdown, [B_PATH]: closedMarkdown },
      open: { path: A_PATH, markdown: openMarkdown },
    });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(openMarkdown, A_PATH, "b.md", "c.md"),
        editFrom(closedMarkdown, B_PATH, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    // 磁盘批量端口只拿到未打开的那一篇；打开文档只在 buffer 里改。
    expect(harness.writeBatches).toHaveLength(1);
    expect(harness.writeBatches[0]!.map((edit) => edit.path)).toEqual([B_PATH]);
    expect(harness.bufferWrites).toEqual(["见 [b](c.md)\n"]);
    expect(harness.files.get(A_PATH)).toBe(openMarkdown);
    expect(harness.files.get(B_PATH)).toBe("见 [b](c.md)\n");
    expect(outcome.stats.fixed).toBe(2);

    // 一笔 journal 同时覆盖磁盘条目与 buffer 条目。
    expect(harness.journal.size()).toBe(1);
    expect(harness.journal.peek()?.map((entry) => entry.path)).toEqual([B_PATH, A_PATH]);
    expect(harness.journal.peek()?.[1]).toMatchObject({ wasOpen: true, before: openMarkdown });
  });

  it("A5b 磁盘写成功但打开文档 stale → 跳过 buffer，磁盘改动与磁盘条目保留", async () => {
    const openMarkdown = "见 [b](b.md)\n";
    const closedMarkdown = "见 [b](b.md)\n";
    const harness = createHarness({
      files: { [A_PATH]: openMarkdown, [B_PATH]: closedMarkdown },
      open: { path: A_PATH, markdown: openMarkdown },
      bufferStatus: "skipped",
    });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(openMarkdown, A_PATH, "b.md", "c.md"),
        editFrom(closedMarkdown, B_PATH, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.files.get(B_PATH)).toBe("见 [b](c.md)\n");
    expect(harness.files.get(A_PATH)).toBe(openMarkdown);
    expect(outcome.stats).toMatchObject({ fixed: 1, stale: 1, bufferSkipped: 1 });
    // journal 只含磁盘条目：stale 的 buffer 改动从未发生，不能出现在撤销里。
    expect(harness.journal.peek()?.map((entry) => entry.path)).toEqual([B_PATH]);
    expect(harness.changedBatches).toEqual([[B_PATH]]);
  });

  it("读取期间用户切了文档 → 跳过 buffer，绝不写进另一篇文档", async () => {
    const openMarkdown = "见 [b](b.md)\n";
    const closedMarkdown = "见 [b](b.md)\n";
    const otherMarkdown = "另一篇正文\n";
    // 读磁盘文档时用户切走：此时 apply 还在异步段里，绝不能把内容推进新文档的 buffer。
    const harness = createHarness({
      files: { [A_PATH]: openMarkdown, [B_PATH]: closedMarkdown },
      open: { path: A_PATH, markdown: openMarkdown },
      onRead: () => harness.setOpen(`${ROOT}/docs/other.md`, otherMarkdown),
    });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(openMarkdown, A_PATH, "b.md", "c.md"),
        editFrom(closedMarkdown, B_PATH, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.bufferWrites).toEqual([]);
    expect(outcome.stats).toMatchObject({ fixed: 1, stale: 1, bufferSkipped: 1 });
    expect(harness.journal.peek()?.map((entry) => entry.path)).toEqual([B_PATH]);
  });

  it("读取期间用户继续输入 → buffer 视为已变化并跳过（磁盘改动保留）", async () => {
    const openMarkdown = "见 [b](b.md)\n";
    const closedMarkdown = "见 [b](b.md)\n";
    // 读磁盘文档时用户在打开文档里又敲了一行：apply 不能覆盖这些字。
    const harness = createHarness({
      files: { [A_PATH]: openMarkdown, [B_PATH]: closedMarkdown },
      open: { path: A_PATH, markdown: openMarkdown },
      onRead: () => harness.setOpen(A_PATH, `刚敲的一行\n${openMarkdown}`),
    });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(openMarkdown, A_PATH, "b.md", "c.md"),
        editFrom(closedMarkdown, B_PATH, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.bufferWrites).toEqual([]);
    expect(outcome.stats).toMatchObject({ fixed: 1, stale: 1, bufferSkipped: 1 });
    // 磁盘条目仍在 journal 里：跳过 buffer 不影响撤销磁盘部分。
    expect(harness.journal.peek()?.map((entry) => entry.path)).toEqual([B_PATH]);
  });

  it("A12 applyOpenDocument 抛错时磁盘条目已提交，仍可撤销磁盘部分", async () => {
    const openMarkdown = "见 [b](b.md)\n";
    const closedMarkdown = "见 [b](b.md)\n";
    const harness = createHarness({
      files: { [A_PATH]: openMarkdown, [B_PATH]: closedMarkdown },
      open: { path: A_PATH, markdown: openMarkdown },
      throwOnBuffer: true,
    });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(openMarkdown, A_PATH, "b.md", "c.md"),
        editFrom(closedMarkdown, B_PATH, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(outcome.stats).toMatchObject({ fixed: 1, stale: 1, bufferSkipped: 1 });
    expect(harness.journal.peek()?.map((entry) => entry.path)).toEqual([B_PATH]);

    const undone = await harness.journal.undoLast(harness.ports);
    expect(undone?.restored).toEqual([B_PATH]);
    expect(harness.files.get(B_PATH)).toBe(closedMarkdown);
  });
});

describe("apply：失败与回滚", () => {
  it("A5 写入前版本变化 → 整批回滚，磁盘回到旧字节且不提交 journal", async () => {
    const first = GLYPH_FIRST;
    const second = GLYPH_SECOND;
    // 读取 c.md 之后被外部改写：写入时 rename 前的复验必须拒绝这一批。
    const harness = createHarness({
      files: { [A_PATH]: first, [C_PATH]: second },
      externalWriteAfterRead: { [C_PATH]: "见 [b](b.md) 外部改写\n" },
    });
    const edits = [
      editFrom(first, A_PATH, "b.md", "c.md"),
      editFrom(second, C_PATH, "b.md", "c.md"),
    ];

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(...edits),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(outcome.stats).toMatchObject({ fixed: 0, rolledBack: true });
    expect(outcome.failure).toMatchObject({ path: C_PATH, phase: "conflict" });
    expect(harness.files.get(A_PATH)).toBe(first);
    expect(harness.files.get(C_PATH)).toBe("见 [b](b.md) 外部改写\n");
    expect(harness.journal.size()).toBe(0);
    expect(harness.bufferWrites).toEqual([]);
  });

  it("A6 中途写入失败 → 已写文件回滚、journal 不提交，回滚失败的文件如实上报", async () => {
    const first = GLYPH_FIRST;
    const second = GLYPH_SECOND;
    const harness = createHarness({
      files: { [A_PATH]: first, [C_PATH]: second },
      failWriteAt: [C_PATH],
      failRollback: true,
    });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(first, A_PATH, "b.md", "c.md"),
        editFrom(second, C_PATH, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(outcome.stats).toMatchObject({ fixed: 0, rolledBack: true });
    expect(outcome.failure).toMatchObject({ path: C_PATH, phase: "rename" });
    expect(outcome.rollback).toEqual({ restored: [], failed: [A_PATH] });
    // 回滚失败的文件继续持有新内容：索引必须重读它，否则图谱还是旧事实。
    expect(harness.files.get(A_PATH)).toBe("见 [b](c.md)\n");
    expect(harness.journal.size()).toBe(0);
    expect(harness.changedBatches).toEqual([[A_PATH]]);
  });

  it("A6b 磁盘写失败时不推 buffer、不提交 journal（调用顺序由计数验证）", async () => {
    const openMarkdown = "见 [b](b.md)\n";
    const closedMarkdown = "见 [b](b.md)\n";
    const harness = createHarness({
      files: { [A_PATH]: openMarkdown, [B_PATH]: closedMarkdown },
      open: { path: A_PATH, markdown: openMarkdown },
      failWriteAt: [B_PATH],
    });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(openMarkdown, A_PATH, "b.md", "c.md"),
        editFrom(closedMarkdown, B_PATH, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(outcome.stats.rolledBack).toBe(true);
    expect(harness.writeBatches).toHaveLength(1);
    expect(harness.bufferWrites).toEqual([]);
    expect(harness.journal.size()).toBe(0);
    expect(harness.files.get(A_PATH)).toBe(openMarkdown);
  });

  it("A13 读取时文档已消失 → 丢弃该文档项并计数，其余文档继续", async () => {
    const first = GLYPH_FIRST;
    const second = GLYPH_SECOND;
    const harness = createHarness({ files: { [A_PATH]: first, [C_PATH]: second } });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(
        editFrom(first, A_PATH, "b.md", "c.md"),
        editFrom(second, `${ROOT}/docs/moved.md`, "b.md", "c.md"),
      ),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(outcome.stats).toMatchObject({ fixed: 1, dropped: 1 });
    expect(harness.files.get(A_PATH)).toBe("见 [b](c.md)\n");
    expect(harness.journal.peek()?.map((entry) => entry.path)).toEqual([A_PATH]);
  });

  it("A15 合并队列后某文档路径已失效 → 其余文档照常应用", async () => {
    const first = GLYPH_FIRST;
    const vanished = "见 [b](b.md)\n";
    const files: Record<string, string> = { [A_PATH]: first, [B_PATH]: vanished };
    const planOne = planOf(editFrom(first, A_PATH, "b.md", "c.md"));
    const planTwo = planOf(editFrom(vanished, B_PATH, "b.md", "c.md"));
    const merged = mergeLinkUpdatePlans([planOne, planTwo]);
    // apply 之前用户把 b.md 挪走了。
    delete files[B_PATH];
    const harness = createHarness({ files });

    const outcome = await applyLinkUpdatePlan({
      plan: merged,
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(outcome.stats).toMatchObject({ fixed: 1, dropped: 1 });
    expect(harness.files.get(A_PATH)).toBe("见 [b](c.md)\n");
  });
});

describe("apply：勾选与合并", () => {
  it("A16 只应用勾选项：未勾选的不读取、不写入、不计数", async () => {
    const markdown = "见 [b](b.md) 与 [c](c.md)\n";
    const harness = createHarness({ files: { [A_PATH]: markdown } });
    const bEdit = editFrom(markdown, A_PATH, "b.md", "b-renamed.md", 0);
    const cEdit = editFrom(markdown, A_PATH, "c.md", "c-renamed.md", 0);

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(bEdit, cEdit),
      selectedEditIds: new Set([linkUpdateEditKey(cEdit)]),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(harness.files.get(A_PATH)).toBe("见 [b](b.md) 与 [c](c-renamed.md)\n");
    expect(outcome.stats).toMatchObject({ fixed: 1, dropped: 0 });
  });

  it("A16b 全部未勾选时不产生任何读写", async () => {
    const markdown = "见 [b](b.md)\n";
    const harness = createHarness({ files: { [A_PATH]: markdown } });

    const outcome = await applyLinkUpdatePlan({
      plan: planOf(editFrom(markdown, A_PATH, "b.md", "c.md")),
      selectedEditIds: new Set<string>(),
      ports: harness.ports,
      journal: harness.journal,
    });

    expect(outcome.stats).toMatchObject({ fixed: 0, dropped: 0 });
    expect(harness.writeBatches).toEqual([]);
    expect(harness.journal.size()).toBe(0);
  });

  it("A11/A14 合并计划 last-plan-wins，一次 apply 只写一笔 journal", async () => {
    const markdown = "见 [b](b.md)\n";
    const harness = createHarness({ files: { [A_PATH]: markdown } });
    // 连续两次移动：后一个计划对同一段地址给出不同结论。
    const merged = mergeLinkUpdatePlans([
      planOf(editFrom(markdown, A_PATH, "b.md", "x.md")),
      planOf(editFrom(markdown, A_PATH, "b.md", "y.md")),
    ]);

    const outcome = await applyLinkUpdatePlan({
      plan: merged,
      ports: harness.ports,
      journal: harness.journal,
    });

    // 若先应用 plan1，地址会变成 x.md，plan2 就会被误判成「用户已手改」。
    expect(harness.files.get(A_PATH)).toBe("见 [b](y.md)\n");
    expect(outcome.stats).toMatchObject({ fixed: 1, dropped: 0 });
    expect(harness.journal.size()).toBe(1);
    expect(harness.journal.peek()).toHaveLength(1);
  });
});

it("keeps selected locked source edits pending while recording only the writable files", async () => {
  const harness = createHarness({
    files: { [A_PATH]: GLYPH_FIRST, [B_PATH]: GLYPH_SECOND, [C_PATH]: GLYPH_FIRST },
  });
  const locked = new AbortController();
  locked.abort();
  const writable = new AbortController();
  const edits = [
    editFrom(GLYPH_FIRST, A_PATH, "b.md", "c.md"),
    editFrom(GLYPH_SECOND, B_PATH, "b.md", "c.md"),
    editFrom(GLYPH_FIRST, C_PATH, "b.md", "c.md"),
  ];
  const result = await applyLinkUpdatePlan({
    plan: planOf(...edits),
    journal: harness.journal,
    selectedEditIds: new Set(edits.slice(0, 2).map(linkUpdateEditKey)),
    ports: {
      ...harness.ports,
      getWriteSignal: (path) => (path === B_PATH ? writable.signal : locked.signal),
    },
  });
  expect(result.stats).toMatchObject({ fixed: 1, lockedDocuments: 1, lockedEdits: 1 });
  expect(result.lockedEditIds).toEqual(new Set([linkUpdateEditKey(edits[0]!)]));
  expect(harness.files.get(A_PATH)).toBe(GLYPH_FIRST);
  expect(harness.files.get(B_PATH)).toBe(GLYPH_SECOND.replace("b.md", "c.md"));
  expect(harness.files.get(C_PATH)).toBe(GLYPH_FIRST);
  expect(harness.journal.peek()?.map(({ path }) => path)).toEqual([B_PATH]);
  expect(harness.changedBatches).toEqual([[B_PATH]]);
});

it("does not write or add undo entries when a source locks and unlocks during a pending read", async () => {
  const beforeLock = new AbortController();
  const afterUnlock = new AbortController();
  let active = beforeLock.signal;
  const harness = createHarness({
    files: { [A_PATH]: GLYPH_FIRST },
    onRead() {
      beforeLock.abort();
      active = afterUnlock.signal;
    },
  });
  const result = await applyLinkUpdatePlan({
    plan: planOf(editFrom(GLYPH_FIRST, A_PATH, "b.md", "c.md")),
    journal: harness.journal,
    ports: { ...harness.ports, getWriteSignal: () => active },
  });
  expect(result.stats).toMatchObject({ fixed: 0, lockedDocuments: 1, lockedEdits: 1 });
  expect(harness.writeBatches).toEqual([]);
  expect(harness.journal.size()).toBe(0);
});
