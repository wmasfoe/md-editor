import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import { basename } from "@md-editor/file-system";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractMarkdownReferences } from "@md-editor/editor";
import type { MarkdownReference } from "@md-editor/editor";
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
  extractReferences?: (markdown: string) => readonly MarkdownReference[],
): ReferenceIndexStore {
  const store = createReferenceIndexStore({ ports, extractReferences });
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

  it("defers overlay extraction for large documents instead of blocking typing", async () => {
    vi.useFakeTimers();
    try {
      const harness = createWorkspaceHarness();
      harness.write("/ws/B.md", "# B\n");
      harness.showFolder("/ws");

      const huge = `${"填充正文\n".repeat(60_000)}[b](./B.md)\n`;
      harness.write("/ws/A.md", huge);
      const extract = vi.fn((markdown: string) => extractMarkdownReferences(markdown));
      const store = createStore(harness.ports, extract);
      await store.getState().start();
      extract.mockClear();

      runtime.document.replaceDocument(
        { markdown: huge, savedMarkdown: "", filePath: "/ws/A.md" },
        { kind: "command", commandId: "reference-index-store.test.large" },
      );
      // 输入路径上不跑完整抽取。
      expect(extract).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(450);
      expect(extract).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
