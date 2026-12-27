import { describe, expect, it } from "vitest";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import { createWorkspaceTextSearch } from "../../../src/app/search/workspace-search";
import { createWorkspaceSearchPorts } from "../../../src/app/search/workspace-search-scope";
import {
  WORKSPACE_SEARCH_MAX_BYTES,
  type WorkspaceSearchBatch,
  type WorkspaceSearchRead,
  type WorkspaceTextSearch,
} from "../../../src/app/search/workspace-search-types";

function folderWith(rootPath: string, ...paths: string[]): MarkdownFolder {
  const children: MarkdownFileTreeNode[] = paths.map((path) => ({
    kind: path.endsWith(".png") ? "asset" : "markdown",
    name: path.split(/[\\/]/u).at(-1) ?? path,
    path,
    size: 1,
  }));
  return {
    rootPath,
    rootName: "notes",
    tree: { kind: "directory", name: "notes", path: rootPath, children },
  };
}

function fixture(root = "/notes") {
  const listeners = new Set<() => void>();
  const disk = new Map<string, { markdown: string; version: string }>();
  let folder: MarkdownFolder | null = folderWith(root);
  let live = {
    filePath: null as string | null,
    markdown: "",
    documentGeneration: 1,
    contentRevision: 1,
  };
  let reads: Array<{ root: string; path: string; metadataOnly: boolean }> = [];
  const host = {
    getFolder: () => folder,
    getDocument: () => live,
    subscribeToFolder(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async read(
      readerRoot: string,
      path: string,
      metadataOnly: boolean,
    ): Promise<WorkspaceSearchRead> {
      reads.push({ root: readerRoot, path, metadataOnly });
      const file = disk.get(path);
      if (!file) return { kind: "skipped", reason: "missing" };
      if (metadataOnly) return { kind: "eligible", filePath: path };
      return { kind: "read", document: { filePath: path, ...file } };
    },
  };
  return {
    host,
    disk,
    reads: () => reads,
    resetReads: () => {
      reads = [];
    },
    setTree(next: MarkdownFolder | null) {
      folder = next;
      for (const listener of listeners) listener();
    },
    setLive(next: Partial<typeof live>) {
      live = { ...live, ...next };
    },
  };
}

function addFiles(fx: ReturnType<typeof fixture>, root: string, files: Record<string, string>) {
  for (const [path, markdown] of Object.entries(files)) {
    fx.disk.set(path, { markdown, version: `v:${path}` });
  }
  fx.setTree(folderWith(root, ...Object.keys(files)));
}

async function collect(search: WorkspaceTextSearch, query: string, caseSensitive?: boolean) {
  const batches: WorkspaceSearchBatch[] = [];
  const run = search.start({ query, caseSensitive }, (batch) => batches.push(batch));
  return {
    result: await run.done,
    groups: batches.flatMap((batch) => batch.groups),
    issues: batches.flatMap((batch) => batch.issues),
    batches,
  };
}

describe("desktop workspace body search", () => {
  it("returns LF UTF-16 offsets, one-based lines and repeated matches in Markdown/MDX", async () => {
    const fx = fixture();
    const raw = "表😀\r\n中文 Foo foo FOO\r世😀foo";
    addFiles(fx, "/notes", { "/notes/one.MDX": raw, "/notes/two.mdown": "Foo" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const result = await collect(search, "foo");
    expect(result.result.progress).toMatchObject({ matchedFiles: 2, totalMatches: 5 });
    const main = result.groups.find((group) => group.path === "/notes/one.MDX")!;
    const normalized = "表😀\n中文 Foo foo FOO\n世😀foo";
    expect(main.matches.map(({ from, to, line }) => [normalized.slice(from, to), line])).toEqual([
      ["Foo", 2],
      ["foo", 2],
      ["FOO", 2],
      ["foo", 3],
    ]);
    expect(main.matches[0]).toMatchObject({
      from: 7,
      to: 10,
      context: { from: 4, text: "中文 Foo foo FOO" },
    });
    expect(main.matches[3]).toMatchObject({ from: 22, to: 25 });
    expect((await collect(search, "FOO", true)).result.progress.totalMatches).toBe(1);
    expect((await collect(search, "中文 Foo")).groups[0]?.matches[0]).toMatchObject({
      from: 4,
      to: 10,
    });
    expect((await collect(search, "😀\r\n中")).groups[0]?.matches[0]).toMatchObject({
      from: 1,
      to: 5,
      line: 1,
    });
    search.dispose();
  });

  it("treats spaces and metacharacters literally and keeps Unicode case folding offsets", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", { "/notes/a.md": "İx  a.*[🙂]  ſΣς KK" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    expect((await collect(search, "")).result.status).toBe("empty-query");
    expect(fx.reads()).toEqual([]);
    expect((await collect(search, " ")).result.progress.totalMatches).toBe(5);
    expect((await collect(search, "a.*[🙂]")).groups[0]?.matches[0]).toMatchObject({
      from: 4,
      to: 11,
    });
    expect((await collect(search, "x")).groups[0]?.matches[0]).toMatchObject({ from: 1, to: 2 });
    expect((await collect(search, "sσ")).result.progress.totalMatches).toBe(1);
    expect((await collect(search, "Σ")).result.progress.totalMatches).toBe(2);
    expect((await collect(search, "k")).result.progress.totalMatches).toBe(2);
    expect((await collect(search, "a".repeat(4097))).result.status).toBe("query-too-long");
    search.dispose();
  });

  it("bounds previews while reporting exact totals and keeps an emoji intact at clipped edges", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", {
      "/notes/a.md": `${"😀".repeat(150)} aaaa ${"😀".repeat(150)}`,
      "/notes/b.markdown": "aaa",
    });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host), {
      totalPreviews: 3,
      previewsPerFile: 2,
    });
    const { groups, result } = await collect(search, "a");
    expect(result.progress).toMatchObject({
      totalMatches: 7,
      returnedMatches: 3,
      matchedFiles: 2,
      truncated: true,
    });
    const first = groups.find((group) => group.path === "/notes/a.md")!;
    expect(first.totalMatches).toBe(4);
    expect(first.matches[0].context).toMatchObject({ leadingClipped: true, trailingClipped: true });
    expect(new TextDecoder().decode(new TextEncoder().encode(first.matches[0].context.text))).toBe(
      first.matches[0].context.text,
    );
    search.dispose();
  });

  it("overlays only the live tree member, including empty or over-limit buffers, and separates untitled", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", { "/notes/a.md": "only disk", "/notes/image.png": "only disk" });
    fx.setLive({ filePath: "/notes/a.md", markdown: "only live" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    expect((await collect(search, "only disk")).groups).toEqual([]);
    expect(fx.reads()).toEqual([{ root: "/notes", path: "/notes/a.md", metadataOnly: true }]);
    const first = await collect(search, "live");
    expect(first.groups).toMatchObject([
      { path: "/notes/a.md", source: { kind: "live", contentRevision: 1 } },
    ]);
    expect((await search.resolve(first.result.generation, first.groups[0])).kind).toBe("live");
    fx.setLive({ markdown: "", contentRevision: 2 });
    expect((await search.resolve(first.result.generation, first.groups[0])).kind).toBe("stale");
    expect((await collect(search, "only")).groups).toEqual([]);
    fx.setLive({
      markdown: "中".repeat(Math.floor(WORKSPACE_SEARCH_MAX_BYTES / 3) + 1),
      contentRevision: 3,
    });
    const large = await collect(search, "only");
    expect(large.result.progress.issueCounts["too-large"]).toBe(1);
    expect(large.groups).toEqual([]);
    fx.setLive({ filePath: null, markdown: "only draft", documentGeneration: 2 });
    expect((await collect(search, "only")).groups).toMatchObject([
      { id: "untitled:2", path: null },
      { path: "/notes/a.md", source: { kind: "disk" } },
    ]);
    fx.setLive({ filePath: "/notes/hidden.md", markdown: "only out of tree" });
    expect((await collect(search, "out of tree")).groups).toEqual([]);
    fx.setTree(null);
    fx.resetReads();
    fx.setLive({ filePath: null, markdown: "only draft" });
    expect((await collect(search, "only")).result.status).toBe("no-workspace");
    expect(fx.reads()).toEqual([]);
    search.dispose();
  });

  it.each([
    ["C:\\Notes", "C:\\Notes\\Résumé.MDX", "c:/notes/résumé.mdx", "C:\\Notes-Outside\\a.md"],
    [
      "\\\\Host\\Share",
      "\\\\Host\\Share\\one.mkd",
      "//?/UNC/host/share/one.mkd",
      "\\\\Host\\Share2\\a.md",
    ],
    ["/notes", "/notes/a\\b.mkD", "/notes/a\\b.mkD", "/notes-other/a.md"],
  ])(
    "matches the current path in a %s tree and excludes sibling roots",
    async (root, treePath, livePath, outside) => {
      const fx = fixture(root);
      addFiles(fx, root, { [treePath]: "disk", [outside]: "outside" });
      fx.setLive({ filePath: livePath, markdown: "overlay" });
      const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
      expect((await collect(search, "overlay")).groups).toMatchObject([
        { path: treePath, source: { kind: "live" } },
      ]);
      expect(fx.reads().map(({ path }) => path)).toEqual([treePath]);
      search.dispose();
    },
  );

  it("revalidates reads across same-size external changes, deleted files, rename, Save As and a root change", async () => {
    const fx = fixture();
    const path = "/notes/a.md";
    addFiles(fx, "/notes", { [path]: "changed here" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const initial = await collect(search, "changed");
    const { generation } = initial.result;
    const [group] = initial.groups;
    expect((await search.resolve(generation, group)).kind).toBe("disk");
    fx.disk.set(path, { markdown: "changed HERE", version: "new" });
    expect((await search.resolve(generation, group)).kind).toBe("stale");
    expect((await collect(search, "HERE", true)).groups).toMatchObject([
      { source: { version: "new" } },
    ]);
    fx.disk.delete(path);
    expect((await collect(search, "changed")).result.progress.issueCounts.missing).toBe(1);
    fx.setLive({ filePath: path, markdown: "live changed" });
    expect((await collect(search, "changed")).groups).toEqual([]);
    const renamed = "/notes/renamed.md";
    addFiles(fx, "/notes", { [renamed]: " disk " });
    fx.setLive({ filePath: renamed });
    const live = await collect(search, "changed");
    fx.setLive({ filePath: "/other/saved-as.md" });
    expect((await search.resolve(live.result.generation, live.groups[0])).kind).toBe("stale");
    fx.setTree(folderWith("/other", "/other/saved-as.md"));
    expect(search.isCurrent(live.result.generation)).toBe(false);
    expect((await search.resolve(live.result.generation, live.groups[0])).kind).toBe("stale");
    search.dispose();
  });

  it("preserves distinct case-sensitive Windows tree members", async () => {
    const root = "C:\\Notes";
    const upper = "C:\\Notes\\Note.md";
    const lower = "C:\\Notes\\note.md";
    const fx = fixture(root);
    addFiles(fx, root, { [upper]: "disk needle", [lower]: "disk needle" });
    fx.setLive({ filePath: "c:/Notes/Note.md", markdown: "live needle" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const { groups } = await collect(search, "needle");
    expect(groups.find((group) => group.path === upper)?.source.kind).toBe("live");
    expect(groups.find((group) => group.path === lower)?.source.kind).toBe("disk");
    expect(new Set(groups.map((group) => group.id)).size).toBe(2);
    search.dispose();
  });

  it("counts malformed, oversized and I/O errors once, without opening assets or retaining full errors", async () => {
    const fx = fixture();
    fx.setTree(
      folderWith("/notes", "/notes/a.mkd", "/notes/b.md", "/notes/c.mdown", "/notes/a.png"),
    );
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: async (_, path) => {
          if (path.endsWith(".mkd")) return { kind: "skipped", reason: "invalid-utf8" };
          if (path.endsWith(".mdown")) return { kind: "skipped", reason: "too-large" };
          if (path.endsWith(".png")) throw new Error("unexpected asset read");
          throw new Error("broken disk");
        },
      }),
    );
    const { result, issues } = await collect(search, "anything");
    expect(result.status).toBe("complete");
    expect(result.progress.issueCounts).toMatchObject({
      "invalid-utf8": 1,
      "too-large": 1,
      "read-failed": 1,
    });
    expect(issues).toHaveLength(3);
    search.dispose();
  });

  it("keeps a shared six-read limit across rapid searches, drops late batches and cancels on root changes", async () => {
    const fx = fixture();
    fx.setLive({ filePath: "/other/current.md" });
    fx.setTree(folderWith("/notes", ...Array.from({ length: 20 }, (_, i) => `/notes/${i}.md`)));
    const pending: Array<() => void> = [];
    let reads = 0;
    const batches: WorkspaceSearchBatch[] = [];
    const ports = createWorkspaceSearchPorts({
      ...fx.host,
      read: (_, path) => {
        reads += 1;
        return new Promise((resolve) =>
          pending.push(() =>
            resolve({
              kind: "read",
              document: { filePath: path, markdown: "old and new", version: "v" },
            }),
          ),
        );
      },
    });
    const search = createWorkspaceTextSearch(ports);
    const started = search.start({ query: "old" }, (batch) => batches.push(batch));
    await Promise.resolve();
    expect(pending).toHaveLength(6);
    const second = search.start({ query: "n" }, (batch) => batches.push(batch));
    const third = search.start({ query: "ne" }, (batch) => batches.push(batch));
    const latest = search.start({ query: "new" }, (batch) => batches.push(batch));
    for (const run of [started, second, third]) {
      expect(await run.done).toMatchObject({ status: "cancelled", progress: { totalMatches: 0 } });
    }
    expect(reads).toBe(6);
    pending.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toBe(7);
    expect(pending).toHaveLength(6);
    expect(batches).toEqual([]);
    pending.pop()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(batches.map((batch) => batch.generation)).toEqual([latest.generation]);
    fx.setTree(folderWith("/other", "/other/new.md"));
    expect(await latest.done).toMatchObject({ status: "cancelled", progress: { totalMatches: 0 } });
    expect(search.isCurrent(latest.generation)).toBe(false);
    search.dispose();
    const reopened = createWorkspaceTextSearch(ports);
    const readsBeforeReopen = reads;
    const newRootRun = collect(reopened, "new");
    await Promise.resolve();
    expect(reads).toBe(readsBeforeReopen);
    for (const settle of pending.splice(0)) settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pending).toHaveLength(1);
    pending.shift()!();
    const reopenedResult = await newRootRun;
    expect(reopenedResult.result.generation).toBeGreaterThan(latest.generation);
    expect(reopenedResult.groups).toMatchObject([{ path: "/other/new.md" }]);
    expect(batches).toHaveLength(1);
    reopened.dispose();
  });

  it("checks latest tree membership after a read starts, even when the root stays the same", async () => {
    const fx = fixture();
    const path = "/notes/doc.md";
    fx.setTree(folderWith("/notes", path));
    let finishRead!: (snapshot: WorkspaceSearchRead) => void;
    const search = createWorkspaceTextSearch(
      createWorkspaceSearchPorts({
        ...fx.host,
        read: () =>
          new Promise((resolve) => {
            finishRead = resolve;
          }),
      }),
    );
    const run = collect(search, "needle");
    await Promise.resolve();
    fx.setTree(folderWith("/notes", "/notes/renamed.md"));
    finishRead({ kind: "read", document: { filePath: path, markdown: "needle", version: "v" } });
    const { result, groups } = await run;
    expect(result.progress.issueCounts.missing).toBe(1);
    expect(groups).toEqual([]);
    search.dispose();
  });

  it("reports fatal batch delivery errors on the current generation", async () => {
    const fx = fixture();
    addFiles(fx, "/notes", { "/notes/a.md": "needle" });
    const search = createWorkspaceTextSearch(createWorkspaceSearchPorts(fx.host));
    const run = search.start({ query: "needle" }, () => {
      throw new Error("delivery interrupted");
    });
    expect(await run.done).toMatchObject({ status: "failed", error: "delivery interrupted" });
    expect(search.isCurrent(run.generation)).toBe(true);
    search.dispose();
  });
});
