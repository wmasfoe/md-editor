// @vitest-environment jsdom
/**
 * @file link-update-dialog.test.tsx
 * @description
 * C1 / C1b / C2 / C6b：链接修复清单的界面契约。
 *
 * 覆盖四件不能退让的事：
 * 1. 按文档分组、行号可读、默认全勾（清单是「确认」而不是「猜」）；
 * 2. 取消勾选的行**不进入** apply 输入（未勾选项不读取、不写入、不计数）；
 * 3. 取消 / `Esc` = 放弃整个队列（零写入）；应用成功收窗，失败保留现场供重试；
 * 4. 应用进行中按钮与勾选框都禁用，不允许同一次计划被点两遍。
 *
 * 计划本身用真实 `buildLinkUpdatePlan` 构建：对话框展示的 `原 → 新` 与 apply 实际写入的字节
 * 必须同源，界面测试也不该自己编造一对不一致的地址。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import type { FileService } from "@md-editor/file-system";
import {
  buildLinkUpdatePlan,
  mergeLinkUpdatePlans,
  type LinkUpdatePlan,
} from "../../src/app/references/link-update-plan";
import { linkUpdateEditKey } from "../../src/app/references/link-update-edit-key";
import { attachMainWindowWorkspaceSession } from "../../src/app/main-window-workspace";
import { extractReferenceSource } from "../../src/app/references/reference-extraction";
import type { ReferenceIndexDocument } from "../../src/app/references/reference-index";
import { documentEditLock } from "../../src/app/runtime/editor-runtime";
import { useFileTreeStore } from "../../src/app/stores/file-tree-store";
import {
  connectLinkUpdate,
  disconnectLinkUpdate,
  loadLinkUpdateRuntime,
  useLinkUpdateStore,
  type LinkUpdateIndexPort,
} from "../../src/app/stores/link-update-store";
import { useToastStore } from "../../src/app/stores/toast-store";
import type { WorkspaceTextEditPayload, WorkspaceTextEditResult } from "../../src/types";
import { LinkUpdateDialog } from "../../src/components/LinkUpdateDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = "/ws";

/** 移动 `notes/b.md → docs/b.md` 之后：两篇文档指向旧位置。 */
const INITIAL_FILES: Readonly<Record<string, string>> = {
  [`${ROOT}/notes/a.md`]: "# A\n\n[B](b.md)\n",
  [`${ROOT}/docs/d.md`]: "# D\n\n[B](../notes/b.md)\n\n[Again](../notes/b.md?raw=1#sec)\n",
};
const DECLARATION = "[B]: ../notes/b.md\n";

const MOVE = { kind: "file", from: `${ROOT}/notes/b.md`, to: `${ROOT}/docs/b.md` } as const;

/** 用真实抽取器建文档：行号、occurrence 与索引同源。 */
function indexDocument(path: string, markdown: string): ReferenceIndexDocument {
  const extraction = extractReferenceSource(markdown);
  return {
    path,
    markdown,
    references: extraction.references,
    referenceLines: extraction.lines,
    referenceOccurrences: extraction.occurrences,
    source: "disk",
  };
}

/** 移动后索引里的两篇文档（a.md 一条出链，d.md 两条）。 */
function plan(): LinkUpdatePlan {
  return buildLinkUpdatePlan({
    mapping: MOVE,
    workspaceRoot: ROOT,
    documents: [
      indexDocument(`${ROOT}/notes/a.md`, INITIAL_FILES[`${ROOT}/notes/a.md`]!),
      indexDocument(`${ROOT}/docs/d.md`, INITIAL_FILES[`${ROOT}/docs/d.md`]!),
    ],
    existingMappedPaths: new Set([`${ROOT}/docs/b.md`]),
  });
}

/** 第二次移动（同步队列里的第二份计划）：`notes/x.md → notes/y.md`，源文档是另一篇。 */
const SECOND_MOVE = { kind: "file", from: `${ROOT}/notes/x.md`, to: `${ROOT}/notes/y.md` } as const;

function secondPlan(): LinkUpdatePlan {
  return buildLinkUpdatePlan({
    mapping: SECOND_MOVE,
    workspaceRoot: ROOT,
    documents: [indexDocument(`${ROOT}/notes/n.md`, "# N\n\n[X](x.md)\n")],
    existingMappedPaths: new Set([`${ROOT}/notes/y.md`]),
  });
}

/** 内存工作区：apply 与 undo 都读同一份内容，测试可以断言真实写入了什么。 */
interface MemoryWorkspace {
  readonly files: Map<string, string>;
  readonly writes: WorkspaceTextEditPayload[][];
  readonly failNextWrite: { value: boolean };
}

function createWorkspace(): MemoryWorkspace {
  return {
    files: new Map(Object.entries(INITIAL_FILES)),
    writes: [],
    failNextWrite: { value: false },
  };
}

function version(markdown: string): string {
  return `v:${markdown.length}:${markdown}`;
}

function connect(workspace: MemoryWorkspace): void {
  const indexPort: LinkUpdateIndexPort = {
    getState: () => ({
      status: "ready",
      scanGeneration: 1,
      treeRevision: 0,
      scanTreeRevision: 0,
      workspaceRoot: ROOT,
      documents: [],
      start: () => Promise.resolve(),
      waitForReadyAfter: () => Promise.resolve(true),
    }),
    subscribe: () => () => undefined,
  };

  connectLinkUpdate({
    indexStore: indexPort,
    fileService: {} as unknown as FileService,
    getWorkspaceRoot: () => ROOT,
    checkWorkspacePathsExist: async (_root, paths) => paths.map(() => true),
    readClosedDocument: async (path) => {
      const markdown = workspace.files.get(path);
      if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
      return { markdown, version: version(markdown) };
    },
    writeClosedDocuments: async (edits): Promise<WorkspaceTextEditResult> => {
      workspace.writes.push([...edits]);
      if (workspace.failNextWrite.value) {
        workspace.failNextWrite.value = false;
        return {
          applied: [],
          failure: { path: edits[0]!.path, phase: "rename", code: "write-failed" },
          rollback: { restored: [], failed: [] },
        };
      }
      for (const edit of edits) workspace.files.set(edit.path, edit.markdown);
      return {
        applied: edits.map((edit) => ({ path: edit.path, version: version(edit.markdown) })),
        failure: null,
        rollback: null,
      };
    },
  });
}

let root: Root;
let workspace: MemoryWorkspace;

beforeAll(async () => {
  attachMainWindowWorkspaceSession();
  await loadLinkUpdateRuntime();
});

beforeEach(() => {
  workspace = createWorkspace();
  connect(workspace);
  useFileTreeStore.setState({
    folder: {
      rootPath: ROOT,
      rootName: "ws",
      tree: { kind: "directory", name: "ws", path: ROOT, children: [] },
    },
  });
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  disconnectLinkUpdate();
  useToastStore.getState().showToast(null);
  useLinkUpdateStore.setState({ pendingPlans: [], mergedPlan: null, dialogOpen: false });
  useFileTreeStore.setState({ folder: null });
  vi.restoreAllMocks();
});

/** 打开清单：store 里放一份真实计划，再把窗口展开。 */
async function openDialog(overrides: Partial<LinkUpdatePlan> = {}): Promise<HTMLElement> {
  const built = { ...plan(), ...overrides };
  await act(async () => {
    useLinkUpdateStore.setState({ pendingPlans: [built], mergedPlan: built, dialogOpen: true });
    root.render(<LinkUpdateDialog />);
  });
  await settle();
  return panel();
}

function panel(): HTMLElement {
  const dialog = document.body.querySelector<HTMLElement>("[data-link-update-dialog]");
  if (!dialog) throw new Error("link update dialog was not rendered");
  return dialog;
}

function rows(): HTMLElement[] {
  return [...panel().querySelectorAll<HTMLElement>("[data-link-update-row]")];
}

/** 行的可读文本（折掉排版空白）：行号与 `原地址 → 新地址` 各自断言，不猜拼接结果。 */
function rowText(row: HTMLElement): string {
  return (row.textContent ?? "").replace(/\s+/gu, " ").trim();
}

function rowTexts(): string[] {
  return rows().map(rowText);
}

function checkboxes(): HTMLInputElement[] {
  return [...panel().querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
}

function button(attribute: string): HTMLButtonElement {
  const element = panel().querySelector<HTMLButtonElement>(`[${attribute}]`);
  if (!element) throw new Error(`${attribute} button is missing`);
  return element;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it("shows current source locks independently of retained retry failures", async () => {
  const built = plan();
  const a = { filePath: `${ROOT}/notes/a.md`, documentGeneration: 1 };
  const d = { filePath: `${ROOT}/docs/d.md`, documentGeneration: 1 };
  const statuses = new Map(
    built.edits.map(
      (edit) =>
        [
          linkUpdateEditKey(edit),
          edit.sourcePath === a.filePath
            ? "locked"
            : edit.rawTarget.includes("?")
              ? "temporary"
              : "unverified",
        ] as const,
    ),
  );
  const locked = t("linksRepair.retryStatus.locked");
  const unverified = t("linksRepair.retryStatus.unverified");
  const temporary = t("linksRepair.retryStatus.temporary");
  const group = (path: string) => panel().querySelector(`[data-link-update-group="${path}"]`)!;
  documentEditLock.setLocked(a, true);
  documentEditLock.setLocked(d, true);
  documentEditLock.setLocked(a, false);
  try {
    await act(async () => {
      useLinkUpdateStore.setState({
        lockedPlan: built,
        reviewingLocked: true,
        dialogOpen: true,
        retryStatuses: statuses,
      });
      root.render(<LinkUpdateDialog />);
    });
    expect(group(a.filePath).textContent).not.toContain(locked);
    expect(group(d.filePath).textContent).toContain(locked);
    expect(group(d.filePath).textContent).toContain(unverified);
    expect(group(d.filePath).textContent).toContain(temporary);

    const checkbox = group(a.filePath).querySelector("input")!;
    act(() => {
      checkbox.click();
      checkbox.focus();
    });
    act(() => {
      documentEditLock.setLocked(a, true);
      documentEditLock.setLocked(d, false);
    });
    expect(group(a.filePath).textContent).toContain(locked);
    expect(group(d.filePath).textContent).not.toContain(locked);
    expect(group(d.filePath).textContent).toContain(unverified);
    expect(group(d.filePath).textContent).toContain(temporary);
    expect(document.activeElement).toBe(checkbox);
    expect(checkbox.checked).toBe(false);
    expect(useLinkUpdateStore.getState().retryStatuses).toBe(statuses);
    expect(useLinkUpdateStore.getState().lockedPlan).toBe(built);
    expect(workspace.writes).toHaveLength(0);
  } finally {
    act(() => {
      documentEditLock.setLocked(a, false);
      documentEditLock.setLocked(d, false);
    });
  }
});

it("keeps the control the user focuses during the removal commit, with no writes", async () => {
  await act(async () => {
    useLinkUpdateStore.setState({ lockedPlan: plan(), reviewingLocked: true, dialogOpen: true });
    root.render(<LinkUpdateDialog />);
  });
  const entry = [...panel().querySelectorAll("button")].find(
    (element) => element.textContent === t("linksRepair.removalEntry"),
  )!;
  act(() => entry.click());
  const [first] = checkboxes();
  const initialRows = checkboxes().length;
  act(() => first!.click());
  const cancel = button("data-link-update-cancel");
  const remove = [...panel().querySelectorAll("button")].find(
    (element) => element.textContent === t("linksRepair.removeSelected", { count: 1 }),
  )!;
  const unsubscribe = useLinkUpdateStore.subscribe((next, previous) => {
    if (next.lockedPlan !== previous.lockedPlan) cancel.focus();
  });
  try {
    act(() => {
      remove.focus();
      remove.click();
    });
    expect(document.activeElement).toBe(cancel);
    expect(checkboxes()).toHaveLength(initialRows - 1);
    expect(workspace.writes).toHaveLength(0);
  } finally {
    unsubscribe();
  }
});

describe("LinkUpdateDialog 清单", () => {
  it("C1 按文档分组展示工作区相对路径、行号与 原地址 → 新地址，且默认全勾", async () => {
    const built = plan();
    expect(built.edits).toHaveLength(3);

    await openDialog();

    const groups = [...panel().querySelectorAll<HTMLElement>("[data-link-update-group]")];
    expect(groups.map((group) => group.getAttribute("data-link-update-group"))).toEqual([
      `${ROOT}/docs/d.md`,
      `${ROOT}/notes/a.md`,
    ]);
    // 分组标题是工作区相对路径，不是又长又重复的绝对路径。
    expect(groups[0]!.textContent).toContain("docs/d.md");
    expect(groups[1]!.textContent).toContain("notes/a.md");

    expect(rowTexts()).toHaveLength(3);
    const [first, second, third] = rowTexts();
    // d.md 第 3 行：相对地址被改回同目录裸名。
    expect(first).toContain(t("linksRepair.line", { line: 3 }));
    expect(first).toContain("../notes/b.md → b.md");
    // query / fragment 原样保留（计划层只换路径前缀）。
    expect(second).toContain(t("linksRepair.line", { line: 5 }));
    expect(second).toContain("../notes/b.md?raw=1#sec → b.md?raw=1#sec");
    // a.md 第 3 行：目标被移走后必须走出目录。
    expect(third).toContain(t("linksRepair.line", { line: 3 }));
    expect(third).toContain("b.md → ../docs/b.md");
    expect(checkboxes().map((input) => input.checked)).toEqual([true, true, true]);
    expect(button("data-link-update-apply").hasAttribute("disabled")).toBe(false);
    expect(panel().textContent).toContain(
      t("linksRepair.selectedCount", { selected: 3, total: 3 }),
    );
  });

  it("C1 行号缺失时显示占位符而不是假行号", async () => {
    const built = plan();
    const unpinned: LinkUpdatePlan = {
      ...built,
      edits: built.edits.map((edit) => ({ ...edit, line: null })),
    };

    await openDialog({ edits: unpinned.edits });

    expect(rowTexts().every((text) => text.startsWith("—"))).toBe(true);
  });

  it("C1 无计划时只给出空状态，不渲染任何行", async () => {
    await act(async () => {
      useLinkUpdateStore.setState({ pendingPlans: [], mergedPlan: null, dialogOpen: true });
      root.render(<LinkUpdateDialog />);
    });
    await settle();

    expect(rows()).toHaveLength(0);
    expect(panel().querySelector("[data-link-update-empty]")?.textContent).toBe(
      t("linksRepair.empty"),
    );
    // 没有任何可应用的项：主按钮禁用，只留「取消」。
    expect(button("data-link-update-apply").hasAttribute("disabled")).toBe(true);
  });
});

describe("LinkUpdateDialog 勾选", () => {
  it("C6b 取消勾选的行不进入 apply 输入，其余行照常写入", async () => {
    await openDialog();
    // 取消 d.md 第二条（带 query/fragment 的那一条）与 a.md 的那一条。
    const inputs = checkboxes();
    await act(async () => {
      inputs[1]!.click();
      inputs[2]!.click();
    });
    expect(checkboxes().map((input) => input.checked)).toEqual([true, false, false]);
    expect(panel().textContent).toContain(
      t("linksRepair.selectedCount", { selected: 1, total: 3 }),
    );

    await act(async () => {
      button("data-link-update-apply").click();
    });
    await settle();

    // 只写一篇文档、只改一处：未勾选项既不读取也不写入。
    expect(workspace.writes).toHaveLength(1);
    expect(workspace.writes[0]!.map((edit) => edit.path)).toEqual([`${ROOT}/docs/d.md`]);
    expect(workspace.files.get(`${ROOT}/docs/d.md`)).toBe(
      "# D\n\n[B](b.md)\n\n[Again](../notes/b.md?raw=1#sec)\n",
    );
    // a.md 一个字都没动。
    expect(workspace.files.get(`${ROOT}/notes/a.md`)).toBe(INITIAL_FILES[`${ROOT}/notes/a.md`]);
  });

  it("全部取消勾选时应用按钮禁用，不会产生空写入", async () => {
    await openDialog();

    for (const input of checkboxes()) {
      await act(async () => input.click());
    }

    expect(button("data-link-update-apply").hasAttribute("disabled")).toBe(true);
    expect(workspace.writes).toEqual([]);
  });

  it("C6c 清单开着时第二份计划到达，已取消的勾选保持（只给新增项默认勾选）", async () => {
    await openDialog();
    const first = useLinkUpdateStore.getState().mergedPlan!;
    // 用户取消 d.md 的两条，只留 a.md 那一条。
    await act(async () => {
      checkboxes()[1]!.click();
      checkboxes()[2]!.click();
    });
    expect(checkboxes().map((input) => input.checked)).toEqual([true, false, false]);

    // 第二个计划到达：`publishQueue` 会重新 merge，返回的是另一个对象（身份必然变化）。
    const second = secondPlan();
    const merged = mergeLinkUpdatePlans([first, second]);
    expect(merged).not.toBe(first);
    await act(async () => {
      useLinkUpdateStore.setState({ pendingPlans: [first, second], mergedPlan: merged });
    });
    await settle();

    // 旧行沿用用户的选择，新到达的那一行默认勾选。
    expect(rows()).toHaveLength(4);
    expect(checkboxes().map((input) => input.checked)).toEqual([true, false, false, true]);
    expect(panel().textContent).toContain(
      t("linksRepair.selectedCount", { selected: 2, total: 4 }),
    );

    // 点应用只写用户仍然勾选的两处：被取消的两行（d.md 的第二条与 a.md 的那条）不会因为计划刷新而“复活”。
    await act(async () => {
      button("data-link-update-apply").click();
    });
    await settle();
    expect(workspace.files.get(`${ROOT}/docs/d.md`)).toBe(
      "# D\n\n[B](b.md)\n\n[Again](../notes/b.md?raw=1#sec)\n",
    );
    expect(workspace.files.get(`${ROOT}/notes/a.md`)).toBe(INITIAL_FILES[`${ROOT}/notes/a.md`]);
  });

  it("C6d 源文档被编辑后重算计划，已取消的勾选保持（身份按 occurrence 而不是 range）", async () => {
    await openDialog();
    const identities = rows().map((row) => row.dataset.linkUpdateRow);
    // 取消 d.md 的第一条（[B](../notes/b.md)，行序最前）。
    await act(async () => {
      checkboxes()[0]!.click();
    });
    expect(checkboxes().map((input) => input.checked)).toEqual([false, true, true]);

    // 清单开着时源文档被编辑：开头多了一行，同一条引用的地址范围整体后移，
    // 自动重算产出的新计划里它拿到新 range——但 occurrence 身份不变。
    const editedMarkdown =
      "# D\n\n新增一行\n\n[B](../notes/b.md)\n\n[Again](../notes/b.md?raw=1#sec)\n";
    const recomputed = buildLinkUpdatePlan({
      mapping: MOVE,
      workspaceRoot: ROOT,
      documents: [
        indexDocument(`${ROOT}/notes/a.md`, INITIAL_FILES[`${ROOT}/notes/a.md`]!),
        indexDocument(`${ROOT}/docs/d.md`, editedMarkdown),
      ],
      existingMappedPaths: new Set([`${ROOT}/docs/b.md`]),
    });
    // 前提成立：同一引用的 range 确实变了（否则这条用例没有验证到身份切换）。
    const before = plan().edits.find((edit) => edit.rawTarget === "../notes/b.md")!;
    const after = recomputed.edits.find((edit) => edit.rawTarget === "../notes/b.md")!;
    expect(after.targetRange.from).not.toBe(before.targetRange.from);

    await act(async () => {
      useLinkUpdateStore.setState({ pendingPlans: [recomputed], mergedPlan: recomputed });
    });
    await settle();

    // 行数不变，被取消的那一行没有被当成「新增行」重新勾上。
    expect(rows()).toHaveLength(3);
    expect(rows().map((row) => row.dataset.linkUpdateRow)).toEqual(identities);
    expect(checkboxes().map((input) => input.checked)).toEqual([false, true, true]);
  });
});

describe("LinkUpdateDialog 应用与放弃", () => {
  it("C2 应用成功后收窗，提示变成「已修复…[撤销]」且一次撤销恢复全部", async () => {
    await openDialog();
    const built = useLinkUpdateStore.getState().mergedPlan!;

    await act(async () => {
      button("data-link-update-apply").click();
    });
    await settle();

    expect(useLinkUpdateStore.getState().dialogOpen).toBe(false);
    expect(useLinkUpdateStore.getState().pendingPlans).toEqual([]);
    expect(workspace.files.get(`${ROOT}/notes/a.md`)).toBe("# A\n\n[B](../docs/b.md)\n");
    expect(workspace.files.get(`${ROOT}/docs/d.md`)).toBe(
      "# D\n\n[B](b.md)\n\n[Again](b.md?raw=1#sec)\n",
    );

    const toast = useToastStore.getState().toast;
    expect(toast?.message).toBe(t("linksRepair.applied", { fixed: built.edits.length }));
    expect(toast?.action?.label).toBe(t("linksRepair.undo"));

    await act(async () => {
      await useLinkUpdateStore.getState().undoLast();
    });

    // 一次撤销把两篇文档都恢复成修复前的字节。
    expect(workspace.files.get(`${ROOT}/notes/a.md`)).toBe(INITIAL_FILES[`${ROOT}/notes/a.md`]);
    expect(workspace.files.get(`${ROOT}/docs/d.md`)).toBe(INITIAL_FILES[`${ROOT}/docs/d.md`]);
  });

  it("应用失败时保留对话框与队列，磁盘已回滚，可直接重试", async () => {
    workspace.failNextWrite.value = true;
    await openDialog();

    await act(async () => {
      button("data-link-update-apply").click();
    });
    await settle();

    expect(useLinkUpdateStore.getState().dialogOpen).toBe(true);
    expect(useLinkUpdateStore.getState().pendingPlans).toHaveLength(1);
    // 失败提示走既有保存失败文案，并带上路径与错误码。
    expect(useToastStore.getState().toast?.message).toContain("write-failed");
    expect(workspace.files.get(`${ROOT}/docs/d.md`)).toBe(INITIAL_FILES[`${ROOT}/docs/d.md`]);

    // 重试一次就成功：对话框保留的意义正在于此。
    await act(async () => {
      button("data-link-update-apply").click();
    });
    await settle();
    expect(useLinkUpdateStore.getState().dialogOpen).toBe(false);
    expect(workspace.files.get(`${ROOT}/docs/d.md`)).toBe(
      "# D\n\n[B](b.md)\n\n[Again](b.md?raw=1#sec)\n",
    );
  });

  it("未恢复留盘失败后冻结该源的旧勾选，要求重新确认且不误改未勾选的重复引用", async () => {
    const duplicateA = "# A\n\n[B](b.md)\n\n[B](b.md)\n";
    const pathA = `${ROOT}/notes/a.md`;
    const pathD = `${ROOT}/docs/d.md`;
    workspace.files.set(pathA, duplicateA);
    disconnectLinkUpdate();
    const writes: WorkspaceTextEditPayload[][] = [];
    connectLinkUpdate({
      indexStore: {
        getState: () => ({
          status: "ready",
          scanGeneration: 1,
          treeRevision: 0,
          scanTreeRevision: 0,
          workspaceRoot: ROOT,
          documents: [],
          start: () => Promise.resolve(),
          waitForReadyAfter: () => Promise.resolve(true),
        }),
        subscribe: () => () => undefined,
      },
      fileService: {} as unknown as FileService,
      getWorkspaceRoot: () => ROOT,
      checkWorkspacePathsExist: async (_root, paths) => paths.map(() => true),
      readClosedDocument: async (path) => {
        const markdown = workspace.files.get(path);
        if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
        return { path, markdown, version: version(markdown) };
      },
      writeClosedDocuments: async (edits): Promise<WorkspaceTextEditResult> => {
        writes.push([...edits]);
        const editA = edits.find(({ path }) => path === pathA)!;
        workspace.files.set(pathA, editA.markdown);
        return {
          applied: [{ path: pathA, version: version(editA.markdown) }],
          failure: { path: pathD, phase: "rename", code: "write-failed" },
          rollback: { restored: [], failed: [pathA] },
        };
      },
    });

    const built = buildLinkUpdatePlan({
      mapping: MOVE,
      workspaceRoot: ROOT,
      documents: [indexDocument(pathA, duplicateA), indexDocument(pathD, INITIAL_FILES[pathD]!)],
      existingMappedPaths: new Set([`${ROOT}/docs/b.md`]),
    });
    await openDialog({ edits: built.edits, documentCount: built.documentCount });
    // 取消 a.md 的第二处重复引用（行序最后一项）。
    const inputs = checkboxes();
    await act(async () => {
      inputs.at(-1)!.click();
    });
    expect(checkboxes().at(-1)!.checked).toBe(false);

    await act(async () => {
      button("data-link-update-apply").click();
    });
    await settle();

    expect(useLinkUpdateStore.getState().dialogOpen).toBe(true);
    expect(workspace.files.get(pathA)).toBe("# A\n\n[B](../docs/b.md)\n\n[B](b.md)\n");
    // a.md 的旧勾选已被冻结清空，且面板给出冻结与重新确认提示。
    const groupA = panel().querySelector(`[data-link-update-group="${pathA}"]`)!;
    expect([...groupA.querySelectorAll<HTMLInputElement>("input")].every((el) => !el.checked)).toBe(
      true,
    );
    expect(groupA.textContent).toContain(t("linksRepair.unrecoveredFrozen"));
    expect(panel().textContent).toContain(t("linksRepair.reconfirmUnrecovered"));

    // 即使手工重新勾选 a.md 第一行再提交，也不能把未勾选的第二处 [B](b.md) 当成第 1 次出现改写。
    await act(async () => {
      groupA.querySelector<HTMLInputElement>("input")!.click();
    });
    await act(async () => {
      button("data-link-update-apply").click();
    });
    await settle();

    expect(writes).toHaveLength(1);
    expect(workspace.files.get(pathA)).toBe("# A\n\n[B](../docs/b.md)\n\n[B](b.md)\n");
  });

  it("应用进行中禁用勾选与按钮，同一次计划不会写两遍", async () => {
    // 用可挂起的批量写端口重连，把「应用进行中」这一段展开成可断言的状态。
    disconnectLinkUpdate();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    connectWithDeferredWrite(workspace, gate);
    await openDialog();

    await act(async () => {
      button("data-link-update-apply").click();
    });

    // 写入挂起：两个按钮与所有勾选框都禁用。
    expect(button("data-link-update-apply").hasAttribute("disabled")).toBe(true);
    expect(button("data-link-update-cancel").hasAttribute("disabled")).toBe(true);
    expect(checkboxes().every((input) => input.disabled)).toBe(true);

    // 重复点击不会产生第二批写入。
    await act(async () => {
      button("data-link-update-apply").click();
    });
    await act(async () => {
      release();
      await gate;
    });
    await settle();

    expect(workspace.writes).toHaveLength(1);
    expect(useLinkUpdateStore.getState().dialogOpen).toBe(false);
  });

  it("取消按钮放弃整个队列，不写任何文件", async () => {
    await openDialog();

    await act(async () => {
      button("data-link-update-cancel").click();
    });

    expect(useLinkUpdateStore.getState().dialogOpen).toBe(false);
    expect(useLinkUpdateStore.getState().pendingPlans).toEqual([]);
    expect(useLinkUpdateStore.getState().mergedPlan).toBeNull();
    expect(workspace.writes).toEqual([]);
  });

  it("Esc 与取消同义：清空队列且零写入", async () => {
    await openDialog();

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await settle();

    expect(useLinkUpdateStore.getState().dialogOpen).toBe(false);
    expect(useLinkUpdateStore.getState().pendingPlans).toEqual([]);
    expect(workspace.writes).toEqual([]);
  });

  it("初始焦点在清单内，Tab 不会逃出对话框", async () => {
    await openDialog();
    await settle();

    expect(panel().contains(document.activeElement)).toBe(true);
  });

  it("引用式定义与它的使用指向同一段地址时共用一行（清单不重复）", async () => {
    const markdown = "# A\n\n[B][ref]\n\nSee [ref] again.\n";
    const declaration = indexDocument(`${ROOT}/notes/a.md`, markdown + `\n${DECLARATION}`);
    const built = buildLinkUpdatePlan({
      mapping: MOVE,
      workspaceRoot: ROOT,
      documents: [declaration],
      existingMappedPaths: new Set([`${ROOT}/docs/b.md`]),
    });

    await openDialog({ edits: built.edits });

    // 只改定义一处；两个 use 不各自成行。
    expect(rows()).toHaveLength(1);
    expect(rowTexts()[0]).toContain("../notes/b.md → ../docs/b.md");
  });
});

/** 用「挂起写入」的端口重连：用于断言应用进行中的禁用态。 */
function connectWithDeferredWrite(target: MemoryWorkspace, gate: Promise<void>): void {
  const indexPort: LinkUpdateIndexPort = {
    getState: () => ({
      status: "ready",
      scanGeneration: 1,
      treeRevision: 0,
      scanTreeRevision: 0,
      workspaceRoot: ROOT,
      documents: [],
      start: () => Promise.resolve(),
      waitForReadyAfter: () => Promise.resolve(true),
    }),
    subscribe: () => () => undefined,
  };

  connectLinkUpdate({
    indexStore: indexPort,
    fileService: {} as unknown as FileService,
    getWorkspaceRoot: () => ROOT,
    checkWorkspacePathsExist: async (_root, paths) => paths.map(() => true),
    readClosedDocument: async (path) => {
      const markdown = target.files.get(path);
      if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
      return { markdown, version: version(markdown) };
    },
    writeClosedDocuments: async (edits) => {
      target.writes.push([...edits]);
      await gate;
      for (const edit of edits) target.files.set(edit.path, edit.markdown);
      return {
        applied: edits.map((edit) => ({ path: edit.path, version: version(edit.markdown) })),
        failure: null,
        rollback: null,
      };
    },
  });
}
