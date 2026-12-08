/**
 * @file reference-index-scan-generation.test.ts
 * @description
 * S1e / S7：索引的扫描代次与「等待目标轮次 ready」的约。
 *
 * 这两件事是链接修复提示的时序地基：
 * - `scanGeneration` 必须在 `set({status:"scanning"})` 的**同一同步段**自增，
 *   否则父组件在 `set({folder})` 前后取样基线会算错；
 * - `waitForReadyAfter` 只能在目标轮次 ready 后为真，并且在超时/ dispose 后返回 false，
 *   永不让调用方的 Promise 悬挂。
 */
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import { basename } from "@md-editor/file-system";
import { afterEach, describe, expect, it } from "vitest";
import type { ReferenceScannerPorts } from "../../../src/app/references/reference-scanner";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";
import {
  createReferenceIndexStore,
  type ReferenceIndexStore,
} from "../../../src/app/stores/reference-index-store";

/** 令牌固定在过去，避免 mtime 落在扫描窗口里让缓存判定抖动。 */
const STABLE_MTIME = 1_000;

function markdownNodes(
  node: MarkdownFileTreeNode,
  entries: MarkdownFileTreeNode[] = [],
): MarkdownFileTreeNode[] {
  if (node.kind === "markdown") {
    entries.push(node);
    return entries;
  }
  for (const child of node.children ?? []) markdownNodes(child, entries);
  return entries;
}

/**
 * 夹具：内存文件表 + 文件树 + 可以闸住的列举。
 *
 * `setHoldLists(true)` 后每轮扫描都挂在 `listMarkdownPaths` 上，测试用 `releaseList()`
 * 逐个放行，从而精确控制「第 N 轮扫描何时完成」。
 * 闸门放在列举而不是读取上：读取可能命中扫描器缓存，那样闸门会被绕过。
 */
function createHarness() {
  const files = new Map<string, string>();
  const gates: (() => void)[] = [];
  let holdLists = false;

  function write(path: string, markdown: string): void {
    files.set(path, markdown);
  }

  function showFolder(rootPath: string): void {
    const children = [...files.entries()]
      .filter(([path]) => path.startsWith(`${rootPath}/`))
      .map(([path, markdown]) => ({
        name: basename(path),
        path,
        kind: "markdown" as const,
        mtimeMs: STABLE_MTIME,
        size: markdown.length,
      }));
    const tree: MarkdownFileTreeNode = {
      kind: "directory",
      name: basename(rootPath),
      path: rootPath,
      children,
    };
    const folder: MarkdownFolder = { rootPath, rootName: basename(rootPath), tree };
    useFileTreeStore.setState({ folder });
  }

  const ports: ReferenceScannerPorts = {
    async listMarkdownPaths(rootPath) {
      if (holdLists) await new Promise<void>((resolve) => gates.push(resolve));
      const folder = useFileTreeStore.getState().folder;
      if (!folder || folder.rootPath !== rootPath) return [];
      return markdownNodes(folder.tree).map((node) => ({
        path: node.path,
        mtimeMs: node.mtimeMs,
        size: node.size,
      }));
    },
    async readMarkdownFile(path) {
      const markdown = files.get(path);
      if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
      return { markdown, version: `v:${path}` };
    },
    async checkPathExists() {
      return false;
    },
  };

  return {
    ports,
    write,
    showFolder,
    setHoldLists(hold: boolean) {
      holdLists = hold;
    },
    /** 放行一轮挂起的扫描。 */
    releaseList() {
      gates.shift()?.();
    },
  };
}

const stores: ReferenceIndexStore[] = [];

function createStore(ports: ReferenceScannerPorts): ReferenceIndexStore {
  const store = createReferenceIndexStore({ ports });
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores.splice(0)) store.getState().dispose();
  useFileTreeStore.setState({ folder: null });
  runtime.document.replaceDocument(
    { markdown: "", savedMarkdown: "", filePath: null },
    { kind: "command", commandId: "reference-index-scan-generation.test.reset" },
  );
});

describe("reference index scanGeneration", () => {
  it("S1e 代次在 set({status:'scanning'}) 的同一同步段自增", async () => {
    const harness = createHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");

    const store = createStore(harness.ports);
    expect(store.getState().scanGeneration).toBe(0);

    const started = store.getState().start();
    // 未 await：扫描已同步置位并代次前进。
    expect(store.getState().status).toBe("scanning");
    expect(store.getState().scanGeneration).toBe(1);
    await started;
    expect(store.getState().status).toBe("ready");

    // 树变化引发的重扫同样在 `set({folder})` 之后同步推进代次。
    harness.showFolder("/ws");
    expect(store.getState().status).toBe("scanning");
    expect(store.getState().scanGeneration).toBe(2);
  });

  it("S1e 旧扫描的晚到结果不会以 ready 写回新代次", async () => {
    const harness = createHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");
    const store = createStore(harness.ports);

    harness.setHoldLists(true);
    const firstScan = store.getState().start();
    expect(store.getState().scanGeneration).toBe(1);
    const secondScan = store.getState().retry();
    expect(store.getState().scanGeneration).toBe(2);

    // 旧一轮结束时已被取消：即使结果晚到也只返回 cancelled，绝不写 ready。
    harness.releaseList();
    await firstScan;
    expect(store.getState().status).toBe("scanning");
    expect(store.getState().scanGeneration).toBe(2);
    expect(store.getState().documents).toEqual([]);

    harness.releaseList();
    await secondScan;
    expect(store.getState().status).toBe("ready");
    expect(store.getState().scanGeneration).toBe(2);
    expect(store.getState().documents.map((document) => document.path)).toEqual(["/ws/A.md"]);
  });

  it("S1f 旧一代扫描晚到的异常不会写成新代次的 error", async () => {
    const harness = createHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");

    let calls = 0;
    let releaseSecond!: () => void;
    const ports: ReferenceScannerPorts = {
      // 第一轮**同步**抛出：异常在 start() 的同一个同步段里产生，随后才轮到 runScan 的 catch。
      // （扫描器对被取消的轮次会直接返回 cancelled，不会抛错，因此这条路径没有 cancelled 兜底，
      //   必须由 `get().scanGeneration !== generation` 拦下。）
      listMarkdownPaths() {
        calls += 1;
        if (calls === 1) throw new Error("folder unreadable");
        return new Promise((resolve) => {
          releaseSecond = () => resolve([{ path: "/ws/A.md", mtimeMs: STABLE_MTIME, size: 4 }]);
        });
      },
      async readMarkdownFile(path) {
        return { markdown: "# A\n", version: `v:${path}` };
      },
      async checkPathExists() {
        return false;
      },
    };

    const store = createStore(ports);
    const first = store.getState().start();
    // 新一代扫描已经启动（代次 2）：旧一代晚到的异常不能覆盖新状态。
    const second = store.getState().retry();

    await first;
    expect(store.getState().scanGeneration).toBe(2);
    expect(store.getState().status).toBe("scanning");
    expect(store.getState().errors).toEqual([]);

    releaseSecond();
    await second;
    expect(store.getState().status).toBe("ready");
    expect(store.getState().errors).toEqual([]);
  });
});

describe("reference index waitForReadyAfter", () => {
  it("S1c 已经 ready 且代次更大 → 立即为真", async () => {
    const harness = createHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");
    const store = createStore(harness.ports);
    await store.getState().start();

    await expect(store.getState().waitForReadyAfter(0)).resolves.toBe(true);
    // 同代次的 ready 不算「更晚的一轮」。
    await expect(store.getState().waitForReadyAfter(1, 10)).resolves.toBe(false);
  });

  it("S1c 目标轮次完成后才 resolve", async () => {
    const harness = createHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");
    const store = createStore(harness.ports);
    await store.getState().start();
    expect(store.getState().scanGeneration).toBe(1);

    harness.setHoldLists(true);
    harness.showFolder("/ws");
    expect(store.getState().scanGeneration).toBe(2);

    let settled: boolean | null = null;
    const waiting = store.getState().waitForReadyAfter(1);
    void waiting.then((value) => {
      settled = value;
    });
    await Promise.resolve();
    expect(settled).toBeNull();

    harness.releaseList();
    await expect(waiting).resolves.toBe(true);
    expect(store.getState().status).toBe("ready");
  });

  it("S2 超时返回 false，不悬挂", async () => {
    const harness = createHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");
    const store = createStore(harness.ports);
    await store.getState().start();

    harness.setHoldLists(true);
    harness.showFolder("/ws");
    await expect(store.getState().waitForReadyAfter(1, 20)).resolves.toBe(false);
    // 超时不影响后续轮次：放行后仍然可以等到 ready。
    harness.releaseList();
    await expect(store.getState().waitForReadyAfter(1)).resolves.toBe(true);
  });

  it("S7 dispose 让等待立即失败，且 dispose 后直接调用也返回 false", async () => {
    const harness = createHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");
    const store = createStore(harness.ports);
    await store.getState().start();

    harness.setHoldLists(true);
    harness.showFolder("/ws");
    const waiting = store.getState().waitForReadyAfter(1);
    store.getState().dispose();

    await expect(waiting).resolves.toBe(false);
    await expect(store.getState().waitForReadyAfter(0)).resolves.toBe(false);
  });
});
