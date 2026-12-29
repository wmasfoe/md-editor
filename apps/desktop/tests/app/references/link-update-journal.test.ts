/**
 * @file link-update-journal.test.ts
 * @description
 * A7/A7b/A7c/A7d/A8/A9：会话内撤销栈（一笔 journal 一次撤销、冲突跳过、部分恢复、路径缺失）。
 *
 * 撤销的安全契约只有一条：**绝不覆盖不是我们写下的内容**。因此每条断言都同时检查
 * 「哪些恢复了」「哪些被计为冲突」以及磁盘/buffer 的最终字节。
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
  createLinkUpdateJournal,
  type LinkUpdateJournalEntry,
  type LinkUpdateUndoPorts,
} from "../../../src/app/references/link-update-journal";

const ROOT = "/ws";
const A_PATH = `${ROOT}/docs/a.md`;
const B_PATH = `${ROOT}/docs/b.md`;
const C_PATH = `${ROOT}/docs/c.md`;

function versionOf(markdown: string): string {
  return `v:${markdown.length}:${markdown}`;
}

/** 未携带基线（`undefined`/`null`）视为不校验，否则必须字节级一致。 */
function matchesVersion(markdown: string, expected: string | null | undefined): boolean {
  return expected === null || expected === undefined || versionOf(markdown) === expected;
}

interface HarnessOptions {
  readonly files: Readonly<Record<string, string>>;
  readonly open?: { readonly path: string; readonly markdown: string };
  /** 这些路径恢复时写入失败（传输层/权限）。 */
  readonly failWriteAt?: readonly string[];
}

interface Harness {
  readonly ports: LinkUpdateUndoPorts;
  readonly files: Map<string, string>;
  readonly writeBatches: WorkspaceTextEditPayload[][];
  readonly bufferWrites: string[];
  readonly changedBatches: string[][];
  /** 模拟用户/外部在撤销前改动 buffer。 */
  setBuffer(markdown: string): void;
  /** 模拟 apply 之后文档被移动/删除。 */
  removeFile(path: string): void;
}

function createHarness(options: HarnessOptions): Harness {
  const files = new Map(
    Object.entries(options.files).map(([path, markdown]) => [normalizePath(path), markdown]),
  );
  const writeBatches: WorkspaceTextEditPayload[][] = [];
  const bufferWrites: string[] = [];
  const changedBatches: string[][] = [];
  const open = options.open
    ? { path: normalizePath(options.open.path), markdown: options.open.markdown }
    : null;

  const rollback = (
    applied: readonly AppliedWorkspaceTextEdit[],
    previous: ReadonlyMap<string, string>,
    failure: WorkspaceTextEditFailure,
  ): WorkspaceTextEditResult => {
    for (const entry of applied) files.set(entry.path, previous.get(entry.path) ?? "");
    return {
      applied: [],
      failure,
      rollback: { restored: applied.map((entry) => entry.path), failed: [] },
    };
  };

  const ports: LinkUpdateUndoPorts = {
    getOpenDocument: () => (open ? { ...open, generation: 4, contentRevision: 2 } : null),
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
      if (!open) return "skipped";
      bufferWrites.push(markdown);
      open.markdown = markdown;
      return "applied";
    },
    markDocumentsChanged: (paths) => {
      changedBatches.push([...paths]);
    },
  };

  return {
    ports,
    files,
    writeBatches,
    bufferWrites,
    changedBatches,
    setBuffer: (markdown) => {
      if (open) open.markdown = markdown;
    },
    removeFile: (path) => files.delete(normalizePath(path)),
  };
}

/** 一条磁盘条目：after 是 apply 写下的内容，afterVersion 是它的令牌。 */
function diskEntry(path: string, before: string, after: string): LinkUpdateJournalEntry {
  return {
    path,
    before,
    after,
    wasOpen: false,
    beforeVersion: versionOf(before),
    afterVersion: versionOf(after),
  };
}

function bufferEntry(path: string, before: string, after: string): LinkUpdateJournalEntry {
  return { path, before, after, wasOpen: true };
}

describe("撤销：一笔 journal 一次恢复", () => {
  it("A7/A14 一次 apply 的多条目（磁盘 + buffer）在撤销时全部恢复", async () => {
    const openBefore = "见 [b](b.md)\n";
    const openAfter = "见 [b](c.md)\n";
    const closedBefore = "也见 [b](b.md)\n";
    const closedAfter = "也见 [b](c.md)\n";
    const harness = createHarness({
      files: { [B_PATH]: closedAfter },
      open: { path: A_PATH, markdown: openAfter },
    });
    const journal = createLinkUpdateJournal();
    // apply 的顺序：先提交磁盘条目，再追加 buffer 条目，两者同属一笔。
    journal.commit([diskEntry(B_PATH, closedBefore, closedAfter)]);
    journal.append([bufferEntry(A_PATH, openBefore, openAfter)]);
    expect(journal.size()).toBe(1);

    const result = await journal.undoLast(harness.ports);

    expect(result).toMatchObject({
      entries: 2,
      restored: [A_PATH, B_PATH],
      conflicts: [],
      failed: [],
    });
    expect(harness.files.get(B_PATH)).toBe(closedBefore);
    // buffer 通过同一条外部编辑协议恢复，没有被悄悄写成磁盘内容。
    expect(harness.bufferWrites).toEqual([openBefore]);
    expect(harness.changedBatches).toEqual([[A_PATH, B_PATH]]);
    expect(journal.size()).toBe(0);
  });

  it("A7b 两次独立应用是两笔 journal，撤销只回退最近一笔", async () => {
    const harness = createHarness({
      files: { [B_PATH]: "见 [b](d.md)\n", [C_PATH]: "见 [c](d.md)\n" },
    });
    const journal = createLinkUpdateJournal();
    journal.commit([diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n")]);
    journal.commit([diskEntry(C_PATH, "见 [c](c.md)\n", "见 [c](d.md)\n")]);
    expect(journal.size()).toBe(2);

    await journal.undoLast(harness.ports);

    expect(harness.files.get(C_PATH)).toBe("见 [c](c.md)\n");
    // 更早那一笔没有被一起撤销。
    expect(harness.files.get(B_PATH)).toBe("见 [b](d.md)\n");
    expect(journal.size()).toBe(1);
    expect(harness.writeBatches).toHaveLength(1);
  });

  it("A9 重复撤销：栈空后不再产生任何写入", async () => {
    const harness = createHarness({ files: { [B_PATH]: "见 [b](c.md)\n" } });
    const journal = createLinkUpdateJournal();
    journal.commit([diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n")]);

    await journal.undoLast(harness.ports);
    const second = await journal.undoLast(harness.ports);

    expect(second).toBeNull();
    expect(harness.writeBatches).toHaveLength(1);
    expect(harness.changedBatches).toHaveLength(1);
  });

  it("A8 撤销只恢复内容，不改变文件位置", async () => {
    const harness = createHarness({ files: { [B_PATH]: "见 [b](c.md)\n" } });
    const journal = createLinkUpdateJournal();
    journal.commit([diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n")]);

    await journal.undoLast(harness.ports);

    // 写入目标仍是原路径：撤销从不移动/改名文件。
    expect(harness.writeBatches[0]!.map((edit) => edit.path)).toEqual([B_PATH]);
    expect([...harness.files.keys()]).toEqual([B_PATH]);
  });
});

describe("撤销：冲突与部分恢复", () => {
  it("A7c 一个文件被外部改过 → 其余恢复，冲突文件保留别人的内容", async () => {
    const harness = createHarness({
      files: { [B_PATH]: "见 [b](c.md)\n", [C_PATH]: "见 [c](c.md)\n 外部改写\n" },
    });
    const journal = createLinkUpdateJournal();
    journal.commit([
      diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n"),
      diskEntry(C_PATH, "见 [c](b.md)\n", "见 [c](c.md)\n"),
    ]);

    const result = await journal.undoLast(harness.ports);

    expect(result).toMatchObject({ restored: [B_PATH], conflicts: [C_PATH], failed: [] });
    expect(harness.files.get(B_PATH)).toBe("见 [b](b.md)\n");
    expect(harness.files.get(C_PATH)).toBe("见 [c](c.md)\n 外部改写\n");
    // 撤销结束后出栈：冲突项不会被反复尝试。
    expect(journal.size()).toBe(0);
  });

  it("A7d 被改文件在撤销前被移走 → 跳过该路径计冲突，其余恢复", async () => {
    const harness = createHarness({
      files: { [B_PATH]: "见 [b](c.md)\n", [C_PATH]: "见 [c](c.md)\n" },
    });
    const journal = createLinkUpdateJournal();
    journal.commit([
      diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n"),
      diskEntry(C_PATH, "见 [c](b.md)\n", "见 [c](c.md)\n"),
    ]);
    harness.removeFile(C_PATH);

    const result = await journal.undoLast(harness.ports);

    expect(result).toMatchObject({ restored: [B_PATH], conflicts: [C_PATH], failed: [] });
    expect(harness.files.get(B_PATH)).toBe("见 [b](b.md)\n");
    expect(harness.files.has(C_PATH)).toBe(false);
    // 整批被拒后逐条重试，才能把「路径已不存在」与「其余可恢复」区分开。
    expect(harness.writeBatches.length).toBeGreaterThan(1);
  });

  it("写入阶段失败（非冲突）单独报告为 failed", async () => {
    const harness = createHarness({
      files: { [B_PATH]: "见 [b](c.md)\n", [C_PATH]: "见 [c](c.md)\n" },
      failWriteAt: [C_PATH],
    });
    const journal = createLinkUpdateJournal();
    journal.commit([
      diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n"),
      diskEntry(C_PATH, "见 [c](b.md)\n", "见 [c](c.md)\n"),
    ]);

    const result = await journal.undoLast(harness.ports);

    expect(result).toMatchObject({ restored: [B_PATH], conflicts: [], failed: [C_PATH] });
    expect(harness.files.get(B_PATH)).toBe("见 [b](b.md)\n");
  });

  it("buffer 已被用户改过 → 跳过该文档计冲突，不覆盖用户内容", async () => {
    const harness = createHarness({ files: {}, open: { path: A_PATH, markdown: "用户又改过\n" } });
    const journal = createLinkUpdateJournal();
    journal.commit([bufferEntry(A_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n")]);

    const result = await journal.undoLast(harness.ports);

    expect(result).toMatchObject({ restored: [], conflicts: [A_PATH] });
    expect(harness.bufferWrites).toEqual([]);
    expect(harness.changedBatches).toEqual([]);
  });

  it("打开文档已切换 → 无法恢复旧 buffer，计为冲突", async () => {
    const harness = createHarness({ files: {}, open: { path: C_PATH, markdown: "另一篇\n" } });
    const journal = createLinkUpdateJournal();
    journal.commit([bufferEntry(A_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n")]);

    const result = await journal.undoLast(harness.ports);

    expect(result).toMatchObject({ restored: [], conflicts: [A_PATH] });
    expect(harness.bufferWrites).toEqual([]);
  });

  it("缺少写入后版本的磁盘条目 → 跳过并计冲突（无法证明未被外部改动）", async () => {
    const harness = createHarness({
      files: { [B_PATH]: "见 [b](c.md)\n", [C_PATH]: "见 [c](c.md)\n" },
    });
    const journal = createLinkUpdateJournal();
    journal.commit([
      diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n"),
      // 没有 afterVersion：撤销无法校验基线，只能跳过。
      { path: C_PATH, before: "见 [c](b.md)\n", after: "见 [c](c.md)\n", wasOpen: false },
    ]);

    const result = await journal.undoLast(harness.ports);

    expect(result).toMatchObject({ restored: [B_PATH], conflicts: [C_PATH], failed: [] });
    expect(harness.files.get(C_PATH)).toBe("见 [c](c.md)\n");
  });

  it("append 并入栈顶：不会产生第二笔 journal", () => {
    const journal = createLinkUpdateJournal();
    journal.commit([diskEntry(B_PATH, "a", "b")]);
    journal.append([bufferEntry(A_PATH, "c", "d")]);

    expect(journal.size()).toBe(1);
    expect(journal.peek()?.map((entry) => entry.path)).toEqual([B_PATH, A_PATH]);

    journal.clear();
    expect(journal.size()).toBe(0);
    expect(journal.peek()).toBeNull();
  });
});

/** 静默路径只留诊断日志：拦下 `console.debug` 既断言存在也不污染测试输出。 */
let debugSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  debugSpy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("撤销：诊断日志", () => {
  it("冲突与写入失败都留下可断言的日志", async () => {
    const harness = createHarness({ files: {} });
    const journal = createLinkUpdateJournal();
    journal.commit([diskEntry(B_PATH, "见 [b](b.md)\n", "见 [b](c.md)\n")]);

    await journal.undoLast(harness.ports);

    expect(debugSpy.mock.calls.flat().join(" ")).toContain(B_PATH);
  });
});

it("keeps a locked residue below newer batches and consumes each successful restoration once", async () => {
  const harness = createHarness({
    files: { [A_PATH]: "a-new", [B_PATH]: "b-new", [C_PATH]: "c-new" },
  });
  const journal = createLinkUpdateJournal();
  let locked = new AbortController();
  const unlocked = new AbortController();
  locked.abort();
  const ports = {
    ...harness.ports,
    getWriteSignal: (path: string) => (path === B_PATH ? locked.signal : unlocked.signal),
  };
  journal.commit([diskEntry(A_PATH, "a-old", "a-new")]);
  journal.commit([diskEntry(B_PATH, "b-old", "b-new"), diskEntry(C_PATH, "c-old", "c-new")]);
  const batch = journal.peek();
  const pending = journal.undoLast(ports);
  expect(await journal.undoLast(ports)).toBeNull();
  expect(await pending).toMatchObject({ restored: [C_PATH], locked: [B_PATH], lockedEdits: 1 });
  expect(journal.peek()).toBe(batch);
  expect(journal.peek()?.map(({ path }) => path)).toEqual([B_PATH]);
  expect((await journal.undoLast(ports))?.locked).toEqual([B_PATH]);
  expect(journal.peek()).toBe(batch);
  harness.files.set(C_PATH, "c-later");
  journal.commit([diskEntry(C_PATH, "c-old", "c-later")]);
  expect((await journal.undoLast(ports))?.restored).toEqual([C_PATH]);
  expect(journal.peek()).toBe(batch);
  locked = new AbortController();
  expect((await journal.undoLast(ports))?.restored).toEqual([B_PATH]);
  expect((await journal.undoLast(ports))?.restored).toEqual([A_PATH]);
  expect(journal.size()).toBe(0);
  expect(harness.changedBatches).toEqual([[C_PATH], [C_PATH], [B_PATH], [A_PATH]]);
});

it("does not write a formerly closed target when a differently cased Windows path is now dirty", async () => {
  const path = "C:/Notes/Draft.md";
  const harness = createHarness({ files: { [path]: "disk after" } });
  const journal = createLinkUpdateJournal();
  journal.commit([diskEntry(path, "disk before", "disk after")]);
  const result = await journal.undoLast({
    ...harness.ports,
    getOpenDocument: () => ({
      path: "c:/notes/DRAFT.md",
      markdown: "unsaved draft",
      generation: 1,
      contentRevision: 1,
      isDirty: true,
    }),
  });
  expect(result?.conflicts).toEqual([path]);
  expect(harness.writeBatches).toEqual([]);
  expect(harness.files.get(path)).toBe("disk after");
});

it("retains a dirty-draft conflict at the top until that disk target can be retried", async () => {
  const harness = createHarness({ files: { [A_PATH]: "a-new", [B_PATH]: "b-new" } });
  const journal = createLinkUpdateJournal();
  journal.commit([diskEntry(A_PATH, "a-old", "a-new")]);
  journal.commit([diskEntry(B_PATH, "b-old", "b-new")]);
  const ports: LinkUpdateUndoPorts = {
    ...harness.ports,
    getOpenDocument: () => ({
      path: B_PATH,
      markdown: "draft",
      generation: 1,
      contentRevision: 1,
      isDirty: true,
    }),
  };
  expect(await journal.undoLast(ports)).toMatchObject({ temporarilyBlocked: [B_PATH] });
  expect(await journal.undoLast(ports)).toMatchObject({ temporarilyBlocked: [B_PATH] });
  expect(harness.writeBatches).toHaveLength(0);
  expect((await journal.undoLast(harness.ports))?.restored).toEqual([B_PATH]);
  expect((await journal.undoLast(harness.ports))?.restored).toEqual([A_PATH]);
});

it("consumes and invalidates only native-confirmed restorations after failed rollback", async () => {
  const harness = createHarness({ files: { [A_PATH]: "a-new", [B_PATH]: "b-new" } });
  const journal = createLinkUpdateJournal();
  journal.commit([diskEntry(A_PATH, "a-old", "a-new"), diskEntry(B_PATH, "b-old", "b-new")]);
  expect(
    await journal.undoLast({
      ...harness.ports,
      writeClosedDocuments: async () => {
        harness.files.set(A_PATH, "a-old");
        return {
          applied: [{ path: A_PATH, version: versionOf("a-old") }],
          failure: { path: B_PATH, phase: "rename", code: "injected-write-failure" },
          rollback: { restored: [], failed: [A_PATH] },
        };
      },
    }),
  ).toMatchObject({ restored: [A_PATH], failed: [B_PATH] });
  expect(harness.changedBatches).toEqual([[A_PATH]]);
  expect(journal.peek()?.map(({ path }) => path)).toEqual([B_PATH]);
  expect((await journal.undoLast(harness.ports))?.restored).toEqual([B_PATH]);
});

it("keeps the original journal's native receipt if a forced disconnect cancels later fallbacks", async () => {
  const harness = createHarness({ files: { [A_PATH]: "a-new", [B_PATH]: "b-new" } });
  const journal = createLinkUpdateJournal();
  const operation = new AbortController();
  journal.commit([diskEntry(A_PATH, "a-old", "a-new"), diskEntry(B_PATH, "b-old", "b-new")]);
  const result = await journal.undoLast(
    {
      ...harness.ports,
      writeClosedDocuments: async (edits) => {
        if (edits.length > 1)
          return {
            applied: [],
            failure: { path: B_PATH, phase: "rename", code: "retry-singly" },
            rollback: { restored: [], failed: [] },
          };
        const receipt = await harness.ports.writeClosedDocuments(edits);
        operation.abort();
        return receipt;
      },
    },
    operation.signal,
  );
  expect(result).toMatchObject({ restored: [A_PATH], failed: [B_PATH] });
  expect(journal.peek()?.map(({ path }) => path)).toEqual([B_PATH]);
  expect(harness.changedBatches).toEqual([[A_PATH]]);
});
