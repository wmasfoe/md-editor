import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import { basename } from "@md-editor/file-system";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractReferenceSource,
  type ReferenceExtraction,
} from "../../../src/app/references/reference-extraction";
import type { extractReferenceSourceInWorker } from "../../../src/app/references/reference-worker";
import { createReferenceIndexStore } from "../../../src/app/stores/reference-index-store";
import type { ReferenceIndexStore } from "../../../src/app/stores/reference-index-store";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import type { ReferenceScannerPorts } from "../../../src/app/references/reference-scanner";

interface HarnessFile {
  readonly markdown: string;
  readonly version: string;
  mtimeMs: number;
  size: number;
  readError?: string;
}

/** 令牌落在 2 s 窗口之外，令牌相等即可安全命中缓存。 */
const OLD_TOKEN_OFFSET = 10_000;

function markdownNodes(node: MarkdownFileTreeNode, entries: MarkdownFileTreeNode[] = []) {
  if (node.kind === "markdown") {
    entries.push(node);
    return entries;
  }
  for (const child of node.children ?? []) markdownNodes(child, entries);
  return entries;
}

/**
 * 桌面端夹具：文件表 + 文件树 + 扫描端口。
 *
 * `listMarkdownPaths` 与桌面默认端口一样从文件树读取（含令牌），因此树变化就是一次差量重扫。
 */
function createWorkspaceHarness() {
  const files = new Map<string, HarnessFile>();
  const reads: string[] = [];
  const state = { listError: null as string | null };

  function write(path: string, markdown: string, options: { mtimeMs?: number } = {}): void {
    files.set(path, {
      markdown,
      version: `v:${path}:${markdown.length}`,
      mtimeMs: options.mtimeMs ?? Date.now() - OLD_TOKEN_OFFSET,
      size: markdown.length,
    });
  }

  function buildTree(rootPath: string): MarkdownFileTreeNode {
    const children = [...files.entries()]
      .filter(([path]) => path.startsWith(`${rootPath}/`))
      .map(([path, file]) => ({
        name: basename(path),
        path,
        kind: "markdown" as const,
        mtimeMs: file.mtimeMs,
        size: file.size,
      }));
    return { name: basename(rootPath), path: rootPath, kind: "directory", children };
  }

  function showFolder(rootPath: string | null): void {
    const folder: MarkdownFolder | null = rootPath
      ? { rootPath, rootName: basename(rootPath), tree: buildTree(rootPath) }
      : null;
    useFileTreeStore.setState({ folder });
  }

  const ports: ReferenceScannerPorts = {
    async listMarkdownPaths(rootPath) {
      if (state.listError) throw new Error(state.listError);
      const folder = useFileTreeStore.getState().folder;
      if (!folder || folder.rootPath !== rootPath) return [];
      return markdownNodes(folder.tree).map((node) => ({
        path: node.path,
        mtimeMs: node.mtimeMs,
        size: node.size,
      }));
    },
    async readMarkdownFile(path) {
      reads.push(path);
      const file = files.get(path);
      if (!file) throw new Error(`ENOENT: ${path}`);
      if (file.readError) throw new Error(file.readError);
      return { markdown: file.markdown, version: file.version };
    },
    async checkPathExists() {
      return false;
    },
  };

  return {
    files: files,
    reads,
    ports,
    write,
    showFolder,
    failList(message: string | null) {
      state.listError = message;
    },
  };
}

const stores: ReferenceIndexStore[] = [];

function createStore(
  ports: ReferenceScannerPorts,
  extractLargeReferences?: typeof extractReferenceSourceInWorker,
): ReferenceIndexStore {
  const store = createReferenceIndexStore({ ports, extractLargeReferences });
  stores.push(store);
  return store;
}

function forwardTargets(store: ReferenceIndexStore, path: string): string[] {
  return (store.getState().forward.get(path) ?? []).map((edge) => edge.to);
}

afterEach(() => {
  for (const store of stores.splice(0)) store.getState().dispose();
  useFileTreeStore.setState({ folder: null });
  runtime.document.replaceDocument(
    { markdown: "", savedMarkdown: "", filePath: null },
    { kind: "command", commandId: "reference-index-store.test.reset" },
  );
});

describe("reference index 目录树修订号", () => {
  it("树换新时 treeRevision 先于扫描前进，并被本轮扫描记录为 scanTreeRevision", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");

    const store = createStore(harness.ports);
    await store.getState().start();
    expect(store.getState().treeRevision).toBe(0);
    expect(store.getState().scanTreeRevision).toBe(0);

    harness.showFolder("/ws");

    // 同一同步段：订阅先把修订号推进到 1，随后启动的扫描记录的必须是这一版树。
    expect(store.getState().treeRevision).toBe(1);
    expect(store.getState().scanTreeRevision).toBe(1);
    expect(store.getState().scanGeneration).toBe(2);
    await vi.waitFor(() => expect(store.getState().status).toBe("ready"));
    expect(store.getState().scanTreeRevision).toBe(1);
  });

  it("waitForReadyAfter 要求本轮读到的树不早于 afterTreeRevision", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "# A\n");
    harness.showFolder("/ws");

    const store = createStore(harness.ports);
    await store.getState().start();

    // 当前 ready 读的是修订号 0 的树：要求「不早于 1」的等待不能被它满足（链接修复等的是移动后的树）。
    await expect(store.getState().waitForReadyAfter(0, 20, 1)).resolves.toBe(false);
    await expect(store.getState().waitForReadyAfter(0, 20, 0)).resolves.toBe(true);

    harness.showFolder("/ws");
    await vi.waitFor(() => expect(store.getState().status).toBe("ready"));

    expect(store.getState().scanTreeRevision).toBe(1);
    await expect(store.getState().waitForReadyAfter(1, 20, 1)).resolves.toBe(true);
  });
});

describe("reference index store", () => {
  it("starts scanning lazily, only when asked", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "[b](./B.md)\n");
    harness.write("/ws/B.md", "# B\n");
    harness.showFolder("/ws");

    const store = createStore(harness.ports);

    expect(store.getState().status).toBe("empty");
    expect(store.getState().workspaceRoot).toBeNull();
    expect(harness.reads).toEqual([]);

    const started = store.getState().start();
    expect(store.getState().status).toBe("scanning");
    await started;

    expect(store.getState().status).toBe("ready");
    expect(store.getState().workspaceRoot).toBe("/ws");
    expect(harness.reads).toHaveLength(2);
    expect(forwardTargets(store, "/ws/A.md")).toEqual(["/ws/B.md"]);
    expect(
      store
        .getState()
        .reverse.get("/ws/B.md")
        ?.map((edge) => edge.from),
    ).toEqual(["/ws/A.md"]);
  });

  it("overlays the open document and rebuilds the index without re-reading", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "[c](./C.md)\n");
    harness.write("/ws/C.md", "# C\n");
    harness.write("/ws/D.md", "# D\n");
    harness.showFolder("/ws");
    runtime.document.replaceDocument(
      { markdown: "[d](./D.md)\n", savedMarkdown: "[c](./C.md)\n", filePath: "/ws/A.md" },
      { kind: "command", commandId: "reference-index-store.test.open" },
    );

    const store = createStore(harness.ports);
    await store.getState().start();

    expect(store.getState().documents.find((entry) => entry.path === "/ws/A.md")?.source).toBe(
      "buffer",
    );
    expect(forwardTargets(store, "/ws/A.md")).toEqual(["/ws/D.md"]);

    runtime.document.applyEditorChange("[d](./D.md)\n[c](./C.md)\n", {
      kind: "renderer",
      clientId: "reference-index-store",
      sequence: 1,
    });

    await vi.waitFor(() =>
      expect(forwardTargets(store, "/ws/A.md")).toEqual(["/ws/C.md", "/ws/D.md"]),
    );
    // 覆盖层重建只重新抽取当前文档，不重读任何磁盘文件。
    expect(harness.reads).toHaveLength(3);
  });

  it("rescans the tree diff and only re-reads changed files", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "[b](./B.md)\n");
    harness.write("/ws/B.md", "# B\n");
    harness.write("/ws/C.md", "# C\n");
    harness.showFolder("/ws");

    const store = createStore(harness.ports);
    await store.getState().start();
    expect(harness.reads).toHaveLength(3);

    harness.write("/ws/B.md", "# B changed\n");
    harness.write("/ws/D.md", "# D\n");
    harness.showFolder("/ws");

    await vi.waitFor(() => expect(store.getState().documents).toHaveLength(4));
    expect(harness.reads).toEqual(["/ws/A.md", "/ws/B.md", "/ws/C.md", "/ws/B.md", "/ws/D.md"]);
  });

  it("resets the index when the workspace root changes", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "[b](./B.md)\n");
    harness.write("/ws/B.md", "# B\n");
    harness.write("/other/X.md", "[y](./Y.md)\n");
    harness.write("/other/Y.md", "# Y\n");
    harness.showFolder("/ws");

    const store = createStore(harness.ports);
    await store.getState().start();

    harness.showFolder("/other");
    await vi.waitFor(() =>
      expect(store.getState().documents.map((document) => document.path)).toEqual([
        "/other/X.md",
        "/other/Y.md",
      ]),
    );

    expect(store.getState().workspaceRoot).toBe("/other");
    expect(store.getState().forward.has("/ws/A.md")).toBe(false);
    expect(store.getState().status).toBe("ready");
  });

  it("invalidates one file when the document watcher reports a disk change", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "[b](./B.md)\n");
    harness.write("/ws/B.md", "# B\n");
    harness.showFolder("/ws");

    const store = createStore(harness.ports);
    await store.getState().start();
    expect(harness.reads).toHaveLength(2);

    await store.getState().handleDocumentChanged("/ws/B.md");

    expect(harness.reads).toEqual(["/ws/A.md", "/ws/B.md", "/ws/B.md"]);
  });

  it("reports a whole-scan failure and recovers on retry", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "[b](./B.md)\n");
    harness.write("/ws/B.md", "# B\n");
    harness.showFolder("/ws");
    harness.failList("folder unreadable");

    const store = createStore(harness.ports);
    await store.getState().start();

    expect(store.getState().status).toBe("error");
    expect(store.getState().errors).toEqual([{ path: "/ws", message: "folder unreadable" }]);

    harness.failList(null);
    await store.getState().retry();

    expect(store.getState().status).toBe("ready");
    expect(store.getState().errors).toEqual([]);
    expect(store.getState().documents).toHaveLength(2);
  });

  it("keeps a per-file read failure visible and re-reads it on retry", async () => {
    const harness = createWorkspaceHarness();
    harness.write("/ws/A.md", "[b](./B.md)\n");
    harness.write("/ws/B.md", "# B\n");
    harness.files.get("/ws/B.md")!.readError = "EACCES: /ws/B.md";
    harness.showFolder("/ws");

    const store = createStore(harness.ports);
    await store.getState().start();

    expect(store.getState().status).toBe("ready");
    expect(store.getState().errors).toEqual([{ path: "/ws/B.md", message: "EACCES: /ws/B.md" }]);
    expect(store.getState().documents.map((document) => document.path)).toEqual(["/ws/A.md"]);

    delete harness.files.get("/ws/B.md")!.readError;
    await store.getState().retry();

    expect(store.getState().errors).toEqual([]);
    expect(store.getState().documents.map((document) => document.path)).toEqual([
      "/ws/A.md",
      "/ws/B.md",
    ]);
    expect(harness.reads.filter((path) => path === "/ws/B.md")).toHaveLength(2);
  });

  it.each([
    { chars: 100_000, delay: 600 },
    { chars: 530_000, delay: 2000 },
  ])("extracts only the latest $chars-character edit after $delay ms", async ({ chars, delay }) => {
    vi.useFakeTimers();
    try {
      const harness = createWorkspaceHarness();
      harness.write("/ws/A.md", "# A\n");
      harness.write("/ws/B.md", "# B\n");
      harness.showFolder("/ws");
      const extract = vi.fn(async (markdown: string) => extractReferenceSource(markdown));
      const store = createStore(harness.ports, extract);
      await store.getState().start();

      const first = `${"填".repeat(chars)}\n\n文档内容`;
      runtime.document.replaceDocument(
        { markdown: first, savedMarkdown: "", filePath: "/ws/A.md" },
        { kind: "command", commandId: "reference-index-store.test.large" },
      );
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(extract).not.toHaveBeenCalled();

      const latest = `${first}\n\n[b](./B.md)\n`;
      runtime.document.applyEditorChange(latest, {
        kind: "renderer",
        clientId: "reference-index-store",
        sequence: 1,
      });
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(extract).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(extract).toHaveBeenCalledTimes(1);
      expect(extract).toHaveBeenCalledWith(latest, expect.any(AbortSignal));
      expect(forwardTargets(store, "/ws/A.md")).toEqual(["/ws/B.md"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["before the worker starts", "while the worker is active"])(
    "coalesces overlay extraction when a rescan completes %s",
    async (timing) => {
      vi.useFakeTimers();
      try {
        const harness = createWorkspaceHarness();
        harness.write("/ws/A.md", "# A\n");
        harness.write("/ws/B.md", "# B\n");
        harness.showFolder("/ws");
        let finishExtraction!: (result: ReferenceExtraction) => void;
        const extract = vi.fn(
          () =>
            new Promise<ReferenceExtraction>((resolve) => {
              finishExtraction = resolve;
            }),
        );
        const store = createStore(harness.ports, extract);
        await store.getState().start();
        const source = `[b](./B.md)\n\n` + "填".repeat(66_000);
        runtime.document.replaceDocument(
          { markdown: source, savedMarkdown: "", filePath: "/ws/A.md" },
          { kind: "command", commandId: "reference-index-store.test.interleave" },
        );
        if (timing === "while the worker is active") await vi.advanceTimersByTimeAsync(600);
        await store.getState().retry();
        if (timing === "before the worker starts") await vi.advanceTimersByTimeAsync(600);
        expect(extract).toHaveBeenCalledTimes(1);
        finishExtraction(extractReferenceSource(source));
        await vi.advanceTimersByTimeAsync(0);
        expect(forwardTargets(store, "/ws/A.md")).toEqual(["/ws/B.md"]);
        await store.getState().retry();
        expect(extract).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["root change", "disposal"])("cancels in-flight extraction on %s", async (event) => {
    vi.useFakeTimers();
    try {
      const harness = createWorkspaceHarness();
      harness.write("/ws/A.md", "# A\n");
      harness.write("/other/C.md", "# C\n");
      harness.showFolder("/ws");
      let finishExtraction!: (result: ReferenceExtraction) => void;
      const extract = vi.fn(
        (_markdown: string, _signal: AbortSignal) =>
          new Promise<ReferenceExtraction>((resolve) => {
            finishExtraction = resolve;
          }),
      );
      const store = createStore(harness.ports, extract);
      await store.getState().start();
      const source = "填".repeat(66_000);
      runtime.document.replaceDocument(
        { markdown: source, savedMarkdown: "", filePath: "/ws/A.md" },
        { kind: "command", commandId: "reference-index-store.test.cancel" },
      );
      await vi.advanceTimersByTimeAsync(600);
      const signal = extract.mock.calls[0]![1];
      if (event === "root change") harness.showFolder("/other");
      else store.getState().dispose();
      expect(signal.aborted).toBe(true);
      finishExtraction(extractReferenceSource(source));
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getState().documents.map(({ path }) => path)).toEqual(
        event === "root change" ? ["/other/C.md"] : [],
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
